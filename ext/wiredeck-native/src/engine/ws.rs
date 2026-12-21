//! WebSocket execution engine over `tokio-tungstenite` + timed `connect_timed`.
//! Supports custom handshake headers, subprotocols, automatic heartbeat, and
//! incoming JSON event matching against documented `ws_events`.

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use http::{HeaderName, HeaderValue};
use serde_json::Value;
use tokio_tungstenite::tungstenite::{Message, client::IntoClientRequest};
use url::Url;

use crate::{
    engine::{
        http::load_or_default_project,
        session::{SessionCommand, StreamSession, create_session_channel},
        transport::{connect_timed_with_settings, resolve_effective_network},
    },
    env::{
        find_env, interpolate, resolve_effective_headers_and_auth, resolve_endpoint_url,
        resolve_variables,
    },
    model::{ExecuteRequestOptions, WsEventSpec},
    pipeline, storage,
};

/// Starts a full-duplex WebSocket session backed by a [`StreamSession`].
pub fn start_ws_session(opts: ExecuteRequestOptions) -> StreamSession {
    let (session, emitter, mut cmd_rx, cancel) = create_session_channel();

    crate::engine::runtime_handle().spawn(async move {
        let project = load_or_default_project(&opts);
        let (vars, _) = resolve_variables(&project, &opts.env_id, &opts.extra_vars);
        let settings = storage::load_global_settings();
        let network = resolve_effective_network(
            find_env(&project, &opts.env_id).map(|e| &e.network),
            &settings,
            30_000,
        );

        let url_str = resolve_endpoint_url(&opts.endpoint, &project, &opts.env_id, &vars);
        let (req_headers, _) = resolve_effective_headers_and_auth(&opts.endpoint, &project, &vars);

        emitter.emit_state("connecting", "").await;
        emitter
            .emit_frame("system", "ws.lifecycle", "", format!("Connecting to {url_str}"))
            .await;

        let parsed = match Url::parse(&url_str) {
            Ok(u) => u,
            Err(e) => {
                emitter.emit_state("error", format!("Invalid WebSocket URL `{url_str}`: {e}")).await;
                return;
            }
        };
        let use_tls = parsed.scheme() == "wss";
        let Some(host) = parsed.host_str() else {
            emitter.emit_state("error", "WebSocket URL missing host").await;
            return;
        };
        let port = parsed.port_or_known_default().unwrap_or(if use_tls { 443 } else { 80 });

        let connected =
            match connect_timed_with_settings(host, port, use_tls, Vec::new(), &network, &settings)
                .await
            {
            Ok(c) => c,
            Err(e) => {
                emitter.emit_state("error", e).await;
                return;
            }
        };

        let mut ws_req = match url_str.as_str().into_client_request() {
            Ok(r) => r,
            Err(e) => {
                emitter.emit_state("error", format!("Handshake request error: {e}")).await;
                return;
            }
        };
        for (k, v) in &req_headers {
            if let (Ok(hn), Ok(hv)) = (
                HeaderName::from_bytes(k.as_bytes()),
                HeaderValue::from_str(v),
            ) {
                ws_req.headers_mut().insert(hn, hv);
            }
        }
        if !opts.endpoint.ws_subprotocols.is_empty() {
            let joined = opts.endpoint.ws_subprotocols.join(", ");
            if let Ok(hv) = HeaderValue::from_str(&joined) {
                ws_req.headers_mut().insert("Sec-WebSocket-Protocol", hv);
            }
        }

        let (ws_stream, resp) = match tokio_tungstenite::client_async(ws_req, connected.stream).await {
            Ok(pair) => pair,
            Err(e) => {
                emitter.emit_state("error", format!("WebSocket handshake failed: {e}")).await;
                return;
            }
        };

        emitter.emit_state("active", "").await;
        emitter
            .emit_frame(
                "system",
                "ws.lifecycle",
                "",
                format!(
                    "Connected ({} · {} · DNS {}µs / TCP {}µs / TLS {}µs)",
                    resp.status(),
                    connected.remote_addr,
                    connected.timing.dns_us,
                    connected.timing.tcp_us,
                    connected.timing.tls_us
                ),
            )
            .await;

        let (mut write, mut read) = ws_stream.split();
        let recv_events: Vec<WsEventSpec> = opts
            .endpoint
            .ws_events
            .iter()
            .filter(|e| e.direction == "receive")
            .cloned()
            .collect();

        let hb_ms = opts.endpoint.ws_heartbeat_ms;
        let hb_payload = interpolate(&opts.endpoint.ws_heartbeat_payload, &vars);
        let mut hb_interval = if hb_ms > 0 {
            Some(tokio::time::interval(Duration::from_millis(hb_ms.max(500) as u64)))
        } else {
            None
        };
        if let Some(iv) = hb_interval.as_mut() {
            iv.tick().await; // skip immediate first tick
        }

        loop {
            tokio::select! {
                _ = cancel.cancelled() => {
                    let _ = write.send(Message::Close(None)).await;
                    emitter.emit_frame("system", "ws.lifecycle", "", "Disconnected by user".to_owned()).await;
                    emitter.emit_state("closed", "").await;
                    break;
                }
                maybe_cmd = cmd_rx.recv() => {
                    match maybe_cmd {
                        Some(SessionCommand::SendText(raw)) => {
                            let text = interpolate(&raw, &vars);
                            if let Err(e) = write.send(Message::Text(text.clone().into())).await {
                                emitter.emit_state("error", format!("Send failed: {e}")).await;
                                break;
                            }
                            emitter.emit_frame("outgoing", "ws.text", "", text).await;
                        }
                        Some(SessionCommand::HalfClose) | None => {
                            let _ = write.send(Message::Close(None)).await;
                            emitter.emit_state("closed", "").await;
                            break;
                        }
                        Some(SessionCommand::CallMcpTool { reply, .. }) => {
                            let _ = reply.send(Err("Not an MCP session".to_owned()));
                        }
                    }
                }
                _ = async {
                    if let Some(iv) = hb_interval.as_mut() {
                        iv.tick().await;
                    } else {
                        std::future::pending::<()>().await;
                    }
                } => {
                    if hb_payload.is_empty() {
                        if write.send(Message::Ping(Vec::new().into())).await.is_ok() {
                            emitter.emit_frame("outgoing", "ws.ping", "heartbeat", "[Ping frame]".to_owned()).await;
                        }
                    } else if write.send(Message::Text(hb_payload.clone().into())).await.is_ok() {
                        emitter.emit_frame("outgoing", "ws.text", "heartbeat", hb_payload.clone()).await;
                    }
                }
                maybe_msg = read.next() => {
                    match maybe_msg {
                        Some(Ok(Message::Text(txt))) => {
                            let text = txt.to_string();
                            let matched = match_ws_event(&text, &recv_events);
                            emitter.emit_frame("incoming", "ws.text", &matched, text).await;
                        }
                        Some(Ok(Message::Binary(bin))) => {
                            let hex = bin.iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(" ");
                            emitter.emit_frame("incoming", "ws.binary", "", hex).await;
                        }
                        Some(Ok(Message::Ping(p))) => {
                            let _ = write.send(Message::Pong(p)).await;
                            emitter.emit_frame("incoming", "ws.ping", "", "[Ping -> Pong]".to_owned()).await;
                        }
                        Some(Ok(Message::Pong(_))) => {
                            emitter.emit_frame("incoming", "ws.pong", "heartbeat", "[Pong]".to_owned()).await;
                        }
                        Some(Ok(Message::Close(frame))) => {
                            let msg = frame
                                .map(|f| format!("Peer closed ({}: {})", f.code, f.reason))
                                .unwrap_or_else(|| "Peer closed connection".to_owned());
                            emitter.emit_frame("system", "ws.lifecycle", "", msg).await;
                            emitter.emit_state("closed", "").await;
                            break;
                        }
                        Some(Ok(Message::Frame(_))) => {}
                        Some(Err(e)) => {
                            emitter.emit_state("error", format!("WebSocket read error: {e}")).await;
                            break;
                        }
                        None => {
                            emitter.emit_state("closed", "").await;
                            break;
                        }
                    }
                }
            }
        }
    });

    session
}

fn match_ws_event(text: &str, receive_specs: &[WsEventSpec]) -> String {
    let Ok(json) = serde_json::from_str::<Value>(text) else {
        return String::new();
    };
    for spec in receive_specs {
        if !spec.match_expr.trim().is_empty() && pipeline::eval_json_match(&spec.match_expr, &json)
        {
            return spec.name.clone();
        }
    }
    String::new()
}
