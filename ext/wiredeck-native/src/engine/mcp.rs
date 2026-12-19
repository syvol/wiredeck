//! Model Context Protocol (MCP) client engine supporting `stdio` subprocesses
//! (with live `stderr` streaming for `<Terminal readOnly />`), `streamable_http`
//! (with `Mcp-Session-Id` header persistence), and `sse` transport.

use std::{
    collections::HashMap,
    path::Path,
    process::Stdio,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};

use bytes::Bytes;
use http::{HeaderName, HeaderValue, Method, Request};
use http_body_util::{BodyExt, Full};
use hyper_util::rt::{TokioExecutor, TokioIo};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    sync::{Mutex, oneshot},
};
use url::Url;

use crate::{
    engine::{
        http::load_or_default_project,
        runtime_handle,
        session::{SessionCommand, SessionEmitter, StreamSession, create_session_channel},
        transport::connect_timed,
    },
    env::{
        find_env, interpolate, resolve_effective_headers_and_auth, resolve_variables,
    },
    model::{EnvNetworkConfig, ExecuteRequestOptions, McpToolSnapshot},
};

/// Starts a live MCP client session (`stdio`, `streamable_http`, or `sse`).
pub fn start_mcp_session(opts: ExecuteRequestOptions) -> StreamSession {
    let (session, emitter, cmd_rx, cancel) = create_session_channel();

    runtime_handle().spawn(async move {
        let project = load_or_default_project(&opts);
        let (vars, _) = resolve_variables(&project, &opts.env_id, &opts.extra_vars);
        let network = find_env(&project, &opts.env_id)
            .map(|e| e.network.clone())
            .unwrap_or_else(|| EnvNetworkConfig {
                proxy: "direct".to_owned(),
                insecure_tls: true,
                timeout_ms: 30_000,
            });

        let transport = if opts.endpoint.mcp_transport_type.is_empty() {
            if !opts.endpoint.mcp_url.is_empty() {
                "streamable_http"
            } else {
                "stdio"
            }
        } else {
            opts.endpoint.mcp_transport_type.as_str()
        };

        if transport == "stdio" {
            run_stdio_mcp(opts, vars, emitter, cmd_rx, cancel).await;
        } else {
            let (req_headers, _) =
                resolve_effective_headers_and_auth(&opts.endpoint, &project, &vars);
            run_http_mcp(opts, vars, req_headers, network, emitter, cmd_rx, cancel).await;
        }
    });

    session
}

// ---------------------------------------------------------------------------
// stdio MCP Subprocess Transport
// ---------------------------------------------------------------------------

async fn run_stdio_mcp(
    opts: ExecuteRequestOptions,
    vars: std::collections::BTreeMap<String, String>,
    emitter: SessionEmitter,
    mut cmd_rx: tokio::sync::mpsc::Receiver<SessionCommand>,
    cancel: tokio_util::sync::CancellationToken,
) {
    let command = interpolate(&opts.endpoint.mcp_command, &vars);
    if command.trim().is_empty() {
        emitter
            .emit_state("error", "MCP stdio command is empty")
            .await;
        return;
    }
    let args: Vec<String> = opts
        .endpoint
        .mcp_args
        .iter()
        .map(|a| interpolate(a, &vars))
        .collect();

    emitter.emit_state("connecting", "").await;
    emitter
        .emit_frame(
            "system",
            "mcp.stderr",
            "spawn",
            format!("\x1b[36m[wiredeck]\x1b[0m spawning stdio MCP: {} {}\r\n", command, args.join(" ")),
        )
        .await;

    let mut cmd = Command::new(&command);
    cmd.args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    if !opts.endpoint.mcp_cwd.trim().is_empty() {
        let cwd_str = interpolate(&opts.endpoint.mcp_cwd, &vars);
        let cwd_path = if Path::new(&cwd_str).is_absolute() || opts.project_root.is_empty() {
            Path::new(&cwd_str).to_path_buf()
        } else {
            Path::new(&opts.project_root).join(&cwd_str)
        };
        if cwd_path.is_dir() {
            cmd.current_dir(cwd_path);
        }
    }
    for (k, v) in &opts.endpoint.mcp_env {
        cmd.env(k, interpolate(v, &vars));
    }
    for req_env in &opts.endpoint.mcp_required_env {
        if req_env.enabled && !req_env.key.trim().is_empty() {
            cmd.env(&req_env.key, interpolate(&req_env.value, &vars));
        }
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            emitter
                .emit_frame(
                    "system",
                    "mcp.stderr",
                    "error",
                    format!("\x1b[31m[spawn error]\x1b[0m {e}\r\n"),
                )
                .await;
            emitter
                .emit_state("error", format!("Failed to spawn `{command}`: {e}"))
                .await;
            return;
        }
    };

    let Some(stdin) = child.stdin.take() else {
        emitter.emit_state("error", "Failed to attach stdin").await;
        return;
    };
    let Some(stdout) = child.stdout.take() else {
        emitter.emit_state("error", "Failed to attach stdout").await;
        return;
    };
    let stderr = child.stderr.take();

    let stdin = Arc::new(Mutex::new(stdin));
    let pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>> =
        Arc::new(Mutex::new(HashMap::new()));
    let next_id = Arc::new(AtomicU64::new(1));

    // Stream stderr live into `mcp.stderr` frames for `<Terminal readOnly />`
    if let Some(err_pipe) = stderr {
        let err_emitter = emitter.clone();
        let err_cancel = cancel.clone();
        tokio::spawn(async move {
            let mut reader = BufReader::new(err_pipe).lines();
            loop {
                tokio::select! {
                    _ = err_cancel.cancelled() => break,
                    line = reader.next_line() => {
                        match line {
                            Ok(Some(l)) => {
                                err_emitter.emit_frame("incoming", "mcp.stderr", "stderr", format!("{l}\r\n")).await;
                            }
                            _ => break,
                        }
                    }
                }
            }
        });
    }

    // Read JSON-RPC responses & notifications from stdout
    let out_emitter = emitter.clone();
    let out_pending = pending.clone();
    let out_cancel = cancel.clone();
    tokio::spawn(async move {
        let mut reader = BufReader::new(stdout).lines();
        loop {
            tokio::select! {
                _ = out_cancel.cancelled() => break,
                line = reader.next_line() => {
                    match line {
                        Ok(Some(raw_line)) => {
                            let trimmed = raw_line.trim();
                            if trimmed.is_empty() {
                                continue;
                            }
                            out_emitter.emit_frame("incoming", "mcp.rpc", "jsonrpc", trimmed.to_owned()).await;
                            if let Ok(msg) = serde_json::from_str::<Value>(trimmed) {
                                if let Some(id) = msg.get("id").and_then(Value::as_u64) {
                                    if let Some(tx) = out_pending.lock().await.remove(&id) {
                                        if let Some(err) = msg.get("error") {
                                            let _ = tx.send(Err(err.to_string()));
                                        } else {
                                            let _ = tx.send(Ok(msg.get("result").cloned().unwrap_or(Value::Null)));
                                        }
                                    }
                                }
                            }
                        }
                        _ => break,
                    }
                }
            }
        }
    });

    // Perform MCP handshake: initialize -> notifications/initialized -> tools/list
    let init_res = send_stdio_rpc(
        &stdin,
        &pending,
        &next_id,
        &emitter,
        "initialize",
        json!({
            "protocolVersion": "2025-03-26",
            "capabilities": {},
            "clientInfo": { "name": "wiredeck", "version": "1.0.0" }
        }),
    )
    .await;

    if let Err(e) = init_res {
        emitter
            .emit_state("error", format!("MCP initialize failed: {e}"))
            .await;
        let _ = child.kill().await;
        return;
    }

    let notif = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
    let _ = write_stdio_json(&stdin, &emitter, &notif).await;

    emitter.emit_state("active", "").await;

    if let Ok(tools_val) = send_stdio_rpc(
        &stdin,
        &pending,
        &next_id,
        &emitter,
        "tools/list",
        json!({}),
    )
    .await
    {
        emitter.emit_mcp_tools(parse_mcp_tools(&tools_val)).await;
    }

    loop {
        tokio::select! {
            _ = cancel.cancelled() => {
                let _ = child.kill().await;
                emitter.emit_state("closed", "").await;
                break;
            }
            maybe_cmd = cmd_rx.recv() => {
                match maybe_cmd {
                    Some(SessionCommand::CallMcpTool { tool_name, arguments_json, reply }) => {
                        let args_val: Value = serde_json::from_str(&arguments_json).unwrap_or_else(|_| json!({}));
                        let res = send_stdio_rpc(
                            &stdin,
                            &pending,
                            &next_id,
                            &emitter,
                            "tools/call",
                            json!({ "name": tool_name, "arguments": args_val }),
                        )
                        .await
                        .map(|v| serde_json::to_string_pretty(&v).unwrap_or_else(|_| v.to_string()));
                        let _ = reply.send(res);
                    }
                    Some(SessionCommand::SendText(raw)) => {
                        let trimmed = raw.trim();
                        if trimmed.starts_with('{') {
                            if let Ok(mut v) = serde_json::from_str::<Value>(trimmed) {
                                if v.get("jsonrpc").is_none() {
                                    if let Some(obj) = v.as_object_mut() {
                                        obj.insert("jsonrpc".to_owned(), json!("2.0"));
                                        obj.insert("id".to_owned(), json!(next_id.fetch_add(1, Ordering::Relaxed)));
                                    }
                                }
                                let _ = write_stdio_json(&stdin, &emitter, &v).await;
                            }
                        } else if !trimmed.is_empty() {
                            let _ = send_stdio_rpc(&stdin, &pending, &next_id, &emitter, trimmed, json!({})).await;
                        }
                    }
                    Some(SessionCommand::HalfClose) | None => {
                        let _ = child.kill().await;
                        emitter.emit_state("closed", "").await;
                        break;
                    }
                }
            }
        }
    }
}

async fn write_stdio_json(
    stdin: &Arc<Mutex<tokio::process::ChildStdin>>,
    emitter: &SessionEmitter,
    payload: &Value,
) -> Result<(), String> {
    let text = payload.to_string();
    emitter
        .emit_frame("outgoing", "mcp.rpc", "jsonrpc", text.clone())
        .await;
    let mut guard = stdin.lock().await;
    guard
        .write_all(format!("{text}\n").as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    guard.flush().await.map_err(|e| e.to_string())
}

async fn send_stdio_rpc(
    stdin: &Arc<Mutex<tokio::process::ChildStdin>>,
    pending: &Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>,
    next_id: &Arc<AtomicU64>,
    emitter: &SessionEmitter,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    let id = next_id.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = oneshot::channel();
    pending.lock().await.insert(id, tx);
    let payload = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": params,
    });
    write_stdio_json(stdin, emitter, &payload).await?;
    tokio::time::timeout(std::time::Duration::from_secs(30), rx)
        .await
        .map_err(|_| format!("MCP stdio RPC `{method}` timed out"))?
        .map_err(|_| "MCP stdio process exited before answering".to_owned())?
}

// ---------------------------------------------------------------------------
// Streamable HTTP / SSE MCP Transport
// ---------------------------------------------------------------------------

async fn run_http_mcp(
    opts: ExecuteRequestOptions,
    vars: std::collections::BTreeMap<String, String>,
    req_headers: Vec<(String, String)>,
    network: EnvNetworkConfig,
    emitter: SessionEmitter,
    mut cmd_rx: tokio::sync::mpsc::Receiver<SessionCommand>,
    cancel: tokio_util::sync::CancellationToken,
) {
    let url_str = interpolate(
        if !opts.endpoint.mcp_url.is_empty() {
            &opts.endpoint.mcp_url
        } else {
            &opts.endpoint.path
        },
        &vars,
    );
    if url_str.trim().is_empty() {
        emitter
            .emit_state("error", "MCP HTTP endpoint URL is empty")
            .await;
        return;
    }

    emitter.emit_state("connecting", "").await;
    let next_id = AtomicU64::new(1);
    let mut session_id: Option<String> = None;

    // 1. Initialize
    let init_id = next_id.fetch_add(1, Ordering::Relaxed);
    let init_body = json!({
        "jsonrpc": "2.0",
        "id": init_id,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-03-26",
            "capabilities": {},
            "clientInfo": { "name": "wiredeck", "version": "1.0.0" }
        }
    });
    let init_resp = post_mcp_jsonrpc(
        &url_str,
        &req_headers,
        &network,
        &mut session_id,
        &emitter,
        &init_body,
    )
    .await;
    if let Err(e) = init_resp {
        emitter
            .emit_state("error", format!("MCP HTTP initialize failed: {e}"))
            .await;
        return;
    }

    // 2. notifications/initialized (best-effort)
    let _ = post_mcp_jsonrpc(
        &url_str,
        &req_headers,
        &network,
        &mut session_id,
        &emitter,
        &json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
    )
    .await;

    emitter.emit_state("active", "").await;

    // 3. tools/list
    let list_id = next_id.fetch_add(1, Ordering::Relaxed);
    if let Ok(list_res) = post_mcp_jsonrpc(
        &url_str,
        &req_headers,
        &network,
        &mut session_id,
        &emitter,
        &json!({ "jsonrpc": "2.0", "id": list_id, "method": "tools/list", "params": {} }),
    )
    .await
    {
        let result_obj = list_res.get("result").unwrap_or(&list_res);
        emitter.emit_mcp_tools(parse_mcp_tools(result_obj)).await;
    }

    // 4. Interactive command loop
    loop {
        tokio::select! {
            _ = cancel.cancelled() => {
                emitter.emit_state("closed", "").await;
                break;
            }
            maybe_cmd = cmd_rx.recv() => {
                match maybe_cmd {
                    Some(SessionCommand::CallMcpTool { tool_name, arguments_json, reply }) => {
                        let id = next_id.fetch_add(1, Ordering::Relaxed);
                        let args_val: Value = serde_json::from_str(&arguments_json).unwrap_or_else(|_| json!({}));
                        let payload = json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "method": "tools/call",
                            "params": { "name": tool_name, "arguments": args_val }
                        });
                        let res = post_mcp_jsonrpc(
                            &url_str,
                            &req_headers,
                            &network,
                            &mut session_id,
                            &emitter,
                            &payload,
                        )
                        .await
                        .and_then(|v| {
                            if let Some(err) = v.get("error") {
                                Err(err.to_string())
                            } else {
                                let inner = v.get("result").unwrap_or(&v);
                                Ok(serde_json::to_string_pretty(inner).unwrap_or_else(|_| inner.to_string()))
                            }
                        });
                        let _ = reply.send(res);
                    }
                    Some(SessionCommand::SendText(raw)) => {
                        let trimmed = raw.trim();
                        let payload = if trimmed.starts_with('{') {
                            serde_json::from_str::<Value>(trimmed).unwrap_or_else(|_| {
                                json!({ "jsonrpc": "2.0", "id": next_id.fetch_add(1, Ordering::Relaxed), "method": trimmed, "params": {} })
                            })
                        } else {
                            json!({ "jsonrpc": "2.0", "id": next_id.fetch_add(1, Ordering::Relaxed), "method": trimmed, "params": {} })
                        };
                        let _ = post_mcp_jsonrpc(
                            &url_str,
                            &req_headers,
                            &network,
                            &mut session_id,
                            &emitter,
                            &payload,
                        )
                        .await;
                    }
                    Some(SessionCommand::HalfClose) | None => {
                        emitter.emit_state("closed", "").await;
                        break;
                    }
                }
            }
        }
    }
}

async fn post_mcp_jsonrpc(
    url_str: &str,
    req_headers: &[(String, String)],
    network: &EnvNetworkConfig,
    session_id: &mut Option<String>,
    emitter: &SessionEmitter,
    payload: &Value,
) -> Result<Value, String> {
    let body_text = payload.to_string();
    let method_label = payload
        .get("method")
        .and_then(Value::as_str)
        .unwrap_or("jsonrpc");
    emitter
        .emit_frame("outgoing", "mcp.rpc", method_label, body_text.clone())
        .await;

    let parsed = Url::parse(url_str).map_err(|e| format!("Invalid MCP URL `{url_str}`: {e}"))?;
    let use_tls = parsed.scheme() == "https";
    let host = parsed.host_str().ok_or("MCP URL missing host")?;
    let port = parsed
        .port_or_known_default()
        .unwrap_or(if use_tls { 443 } else { 80 });

    let alpn = if use_tls {
        vec![b"h2".to_vec(), b"http/1.1".to_vec()]
    } else {
        Vec::new()
    };
    let connected = connect_timed(host, port, use_tls, alpn, network).await?;

    let mut path_and_query = parsed.path().to_owned();
    if path_and_query.is_empty() {
        path_and_query = "/".to_owned();
    }
    if let Some(q) = parsed.query() {
        path_and_query.push('?');
        path_and_query.push_str(q);
    }
    let authority = if let Some(p) = parsed.port() {
        format!("{host}:{p}")
    } else {
        host.to_owned()
    };

    let mut builder = Request::builder().method(Method::POST);
    if connected.alpn_h2 {
        builder = builder.uri(url_str);
    } else {
        builder = builder.uri(&path_and_query).header("Host", &authority);
    }
    builder = builder
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream");
    if let Some(sid) = session_id.as_deref() {
        if let Ok(hv) = HeaderValue::from_str(sid) {
            builder = builder.header("Mcp-Session-Id", hv);
        }
    }
    for (k, v) in req_headers {
        if let (Ok(hn), Ok(hv)) = (
            HeaderName::from_bytes(k.as_bytes()),
            HeaderValue::from_str(v),
        ) {
            builder = builder.header(hn, hv);
        }
    }
    let req = builder
        .body(Full::new(Bytes::from(body_text.into_bytes())))
        .map_err(|e| e.to_string())?;

    let io = TokioIo::new(connected.stream);
    let resp = if connected.alpn_h2 {
        let (mut sender, conn) = hyper::client::conn::http2::handshake(TokioExecutor::new(), io)
            .await
            .map_err(|e| e.to_string())?;
        tokio::spawn(async move {
            let _ = conn.await;
        });
        sender.send_request(req).await.map_err(|e| e.to_string())?
    } else {
        let (mut sender, conn) = hyper::client::conn::http1::handshake(io)
            .await
            .map_err(|e| e.to_string())?;
        tokio::spawn(async move {
            let _ = conn.await;
        });
        sender.send_request(req).await.map_err(|e| e.to_string())?
    };

    if let Some(sid) = resp
        .headers()
        .get("mcp-session-id")
        .and_then(|v| v.to_str().ok())
    {
        *session_id = Some(sid.to_owned());
    }
    let status = resp.status();
    let content_type = resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();

    let collected = resp
        .into_body()
        .collect()
        .await
        .map_err(|e| e.to_string())?;
    let raw_body = String::from_utf8_lossy(&collected.to_bytes()).into_owned();

    if !status.is_success() {
        emitter
            .emit_frame("incoming", "mcp.rpc", "error", format!("HTTP {status}: {raw_body}"))
            .await;
        return Err(format!("HTTP {status}: {raw_body}"));
    }

    if raw_body.trim().is_empty() {
        return Ok(json!({}));
    }

    let json_text = if content_type.contains("event-stream") || raw_body.contains("\ndata:") || raw_body.starts_with("data:") {
        let mut last_data = String::new();
        for line in raw_body.lines() {
            if let Some(d) = line.strip_prefix("data:") {
                let t = d.trim();
                if !t.is_empty() && t != "[DONE]" {
                    last_data = t.to_owned();
                }
            }
        }
        if last_data.is_empty() {
            raw_body.clone()
        } else {
            last_data
        }
    } else {
        raw_body.clone()
    };

    emitter
        .emit_frame("incoming", "mcp.rpc", method_label, json_text.clone())
        .await;

    serde_json::from_str(&json_text).map_err(|e| format!("Invalid MCP JSON-RPC response: {e}"))
}

fn parse_mcp_tools(result_val: &Value) -> Vec<McpToolSnapshot> {
    let Some(tools_arr) = result_val.get("tools").and_then(Value::as_array) else {
        return Vec::new();
    };
    tools_arr
        .iter()
        .map(|t| {
            let schema = t
                .get("inputSchema")
                .or_else(|| t.get("input_schema"))
                .cloned()
                .unwrap_or_else(|| json!({ "type": "object", "properties": {} }));
            McpToolSnapshot {
                name: t
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned(),
                description: t
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned(),
                input_schema_json: serde_json::to_string_pretty(&schema)
                    .unwrap_or_else(|_| "{}".to_owned()),
            }
        })
        .collect()
}
