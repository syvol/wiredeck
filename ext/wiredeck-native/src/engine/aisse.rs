//! AI SSE streaming engine supporting OpenAI Chat / Responses, Anthropic Messages,
//! Google Gemini, Ollama, and Generic SSE streams, plus automatic MCP Tool injection
//! and live TTFT / TPS / Thinking / Tool-Call aggregation.

use std::time::Instant;

use bytes::Bytes;
use http::{HeaderName, HeaderValue, Method, Request};
use http_body_util::{BodyExt, Full};
use hyper_util::rt::{TokioExecutor, TokioIo};
use serde_json::{Value, json};
use url::Url;

use crate::{
    engine::{
        http::load_or_default_project,
        session::{StreamSession, create_session_channel},
        transport::{connect_timed, resolve_effective_network},
    },
    env::{
        find_env, interpolate, merge_prompt_vars, resolve_effective_headers_and_auth,
        resolve_endpoint_url, resolve_variables,
    },
    model::{
        AiTelemetry, AiToolCallItem, ExecuteRequestOptions, HistoryEntry, McpToolSnapshot,
        KvParam, ProtocolKind, UnaryResult,
    },
    storage,
};

fn decode_chunk(pending: &mut Vec<u8>, chunk: &[u8]) -> String {
    pending.extend_from_slice(chunk);
    let mut end = pending.len();
    if let Err(error) = std::str::from_utf8(pending) {
        if error.error_len().is_none() {
            end = error.valid_up_to();
        }
    }
    let text = String::from_utf8_lossy(&pending[..end]).into_owned();
    pending.drain(..end);
    text
}

/// Starts a streaming AI SSE session returning coalesced frames + live `AiTelemetry`.
pub fn start_aisse_session(opts: ExecuteRequestOptions) -> StreamSession {
    let (session, emitter, _cmd_rx, cancel) = create_session_channel();

    crate::engine::runtime_handle().spawn(async move {
        let project = load_or_default_project(&opts);
        let (base_vars, _) = resolve_variables(&project, &opts.env_id, &opts.extra_vars);
        let vars = merge_prompt_vars(&opts.endpoint, &base_vars);
        let settings = storage::load_global_settings();
        let network = resolve_effective_network(
            find_env(&project, &opts.env_id).map(|e| &e.network),
            &settings,
            120_000,
        );

        let url_str = resolve_endpoint_url(&opts.endpoint, &project, &opts.env_id, &vars);
        let (mut req_headers, _) =
            resolve_effective_headers_and_auth(&opts.endpoint, &project, &vars);

        let adapter = if opts.endpoint.ai_adapter.is_empty() {
            "openai-chat".to_owned()
        } else {
            opts.endpoint.ai_adapter.clone()
        };

        let mut body_text = interpolate(&opts.endpoint.body, &vars);

        // Automatically inject mounted MCP tools into request JSON if provided!
        if !opts.injected_mcp_tools.is_empty() {
            if let Ok(mut json_body) = serde_json::from_str::<Value>(&body_text) {
                inject_mcp_tools_into_body(&mut json_body, &adapter, &opts.injected_mcp_tools);
                if let Ok(pretty) = serde_json::to_string_pretty(&json_body) {
                    body_text = pretty;
                }
            }
        }

        if !req_headers
            .iter()
            .any(|(k, _)| k.eq_ignore_ascii_case("content-type"))
        {
            req_headers.push(("Content-Type".to_owned(), "application/json".to_owned()));
        }
        if !req_headers
            .iter()
            .any(|(k, _)| k.eq_ignore_ascii_case("accept"))
        {
            req_headers.push(("Accept".to_owned(), "text/event-stream".to_owned()));
        }

        emitter.emit_state("connecting", "").await;
        emitter
            .emit_frame("outgoing", "sse.request", &adapter, body_text.clone())
            .await;

        let parsed = match Url::parse(&url_str) {
            Ok(u) => u,
            Err(e) => {
                emitter.emit_state("error", format!("Invalid URL `{url_str}`: {e}")).await;
                return;
            }
        };
        let use_tls = parsed.scheme() == "https";
        let Some(host) = parsed.host_str() else {
            emitter.emit_state("error", "URL missing host").await;
            return;
        };
        let port = parsed
            .port_or_known_default()
            .unwrap_or(if use_tls { 443 } else { 80 });

        let alpn = if use_tls {
            vec![b"h2".to_vec(), b"http/1.1".to_vec()]
        } else {
            Vec::new()
        };
        let connected = match connect_timed(host, port, use_tls, alpn, &network).await {
            Ok(c) => c,
            Err(e) => {
                emitter.emit_state("error", e).await;
                return;
            }
        };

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
        let method_str = if opts.endpoint.method.is_empty() {
            "POST"
        } else {
            opts.endpoint.method.as_str()
        };
        let method = Method::from_bytes(method_str.as_bytes()).unwrap_or(Method::POST);

        let mut builder = Request::builder().method(method);
        if connected.alpn_h2 {
            builder = builder.uri(&url_str);
        } else {
            builder = builder
                .uri(&path_and_query)
                .header("Host", &authority);
        }
        for (k, v) in &req_headers {
            if let (Ok(hn), Ok(hv)) = (
                HeaderName::from_bytes(k.as_bytes()),
                HeaderValue::from_str(v),
            ) {
                builder = builder.header(hn, hv);
            }
        }

        let req = match builder.body(Full::new(Bytes::from(body_text.as_bytes().to_vec()))) {
            Ok(r) => r,
            Err(e) => {
                emitter.emit_state("error", format!("Request build error: {e}")).await;
                return;
            }
        };

        let start_time = Instant::now();
        let io = TokioIo::new(connected.stream);
        let resp = if connected.alpn_h2 {
            let (mut sender, conn) =
                match hyper::client::conn::http2::handshake(TokioExecutor::new(), io).await {
                    Ok(p) => p,
                    Err(e) => {
                        emitter.emit_state("error", format!("HTTP/2 handshake failed: {e}")).await;
                        return;
                    }
                };
            crate::engine::runtime_handle().spawn(async move {
                let _ = conn.await;
            });
            match sender.send_request(req).await {
                Ok(r) => r,
                Err(e) => {
                    emitter.emit_state("error", format!("SSE request failed: {e}")).await;
                    return;
                }
            }
        } else {
            let (mut sender, conn) = match hyper::client::conn::http1::handshake(io).await {
                Ok(p) => p,
                Err(e) => {
                    emitter.emit_state("error", format!("HTTP/1.1 handshake failed: {e}")).await;
                    return;
                }
            };
            crate::engine::runtime_handle().spawn(async move {
                let _ = conn.await;
            });
            match sender.send_request(req).await {
                Ok(r) => r,
                Err(e) => {
                    emitter.emit_state("error", format!("SSE request failed: {e}")).await;
                    return;
                }
            }
        };

        let download_start = Instant::now();
        let status = resp.status();
        let mut timing = connected.timing;
        timing.ttfb_us = start_time.elapsed().as_micros().max(1) as u64;
        timing.total_us = timing.dns_us + timing.tcp_us + timing.tls_us + timing.ttfb_us;
        emitter.emit_http_response(UnaryResult {
            protocol: ProtocolKind::Aisse,
            resolved_url: url_str.clone(),
            status_code: status.as_u16() as i32,
            status_text: status.canonical_reason().unwrap_or_default().to_owned(),
            http_version: match resp.version() {
                http::Version::HTTP_2 => "HTTP/2",
                http::Version::HTTP_10 => "HTTP/1.0",
                _ => "HTTP/1.1",
            }.to_owned(),
            headers: resp.headers().iter().map(|(name, value)| {
                KvParam::simple(name.as_str(), String::from_utf8_lossy(value.as_bytes()))
            }).collect(),
            remote_addr: connected.remote_addr,
            tls_summary: connected.tls_summary,
            timing,
            ..Default::default()
        }).await;
        emitter.emit_state("active", "").await;

        let mut body = resp.into_body();
        let mut pending = Vec::new();
        let mut error_body = String::new();
        let mut line_buf = String::new();
        let mut current_event = String::new();
        let mut current_data_lines: Vec<String> = Vec::new();
        let mut state = AiStreamAggregator::new(adapter.clone(), start_time);

        loop {
            tokio::select! {
                _ = cancel.cancelled() => {
                    emitter.emit_frame("system", "sse.lifecycle", "", "Stream aborted by user".to_owned()).await;
                    emitter.emit_state("closed", "").await;
                    break;
                }
                next_frame = body.frame() => {
                    if !matches!(next_frame, Some(Ok(_))) {
                        let tail = String::from_utf8_lossy(&pending).into_owned();
                        error_body.push_str(&tail);
                        emitter.emit_http_body(tail, 0, download_start).await;
                    }
                    match next_frame {
                        Some(Ok(frame)) => {
                            if let Ok(chunk) = frame.into_data() {
                                let text = decode_chunk(&mut pending, &chunk);
                                emitter.emit_http_body(text.clone(), chunk.len() as u64, download_start).await;
                                if !status.is_success() {
                                    error_body.push_str(&text);
                                    continue;
                                }
                                line_buf.push_str(&text);
                                while let Some(nl_pos) = line_buf.find('\n') {
                                    let mut line = line_buf[..nl_pos].to_owned();
                                    line_buf.drain(..=nl_pos);
                                    if line.ends_with('\r') {
                                        line.pop();
                                    }
                                    if line.is_empty() {
                                        if !current_data_lines.is_empty() {
                                            let data = current_data_lines.join("\n");
                                            current_data_lines.clear();
                                            let ev_name = std::mem::take(&mut current_event);
                                            emitter.emit_frame("incoming", "sse.data", &ev_name, data.clone()).await;
                                            if data.trim() == "[DONE]" {
                                                continue;
                                            }
                                            if state.ingest(&ev_name, &data) {
                                                emitter.emit_ai_telemetry(state.snapshot()).await;
                                            }
                                        }
                                    } else if let Some(rest) = line.strip_prefix("event:") {
                                        current_event = rest.trim().to_owned();
                                    } else if let Some(rest) = line.strip_prefix("data:") {
                                        current_data_lines.push(rest.trim_start().to_owned());
                                    } else if adapter == "ollama" && line.starts_with('{') {
                                        // Ollama streams NDJSON without `data:` prefix
                                        emitter.emit_frame("incoming", "sse.data", "ndjson", line.clone()).await;
                                        if state.ingest("ndjson", &line) {
                                            emitter.emit_ai_telemetry(state.snapshot()).await;
                                        }
                                    }
                                }
                            }
                        }
                        Some(Err(e)) => {
                            emitter.emit_state("error", format!("SSE stream read error: {e}")).await;
                            break;
                        }
                        None if !status.is_success() => {
                            emitter.emit_frame("incoming", "sse.error", &status.to_string(), error_body).await;
                            emitter.emit_state("error", format!("HTTP {status}")).await;
                            break;
                        }
                        None => {
                            // Flush trailing data if server omitted final blank line
                            if !current_data_lines.is_empty() {
                                let data = current_data_lines.join("\n");
                                emitter.emit_frame("incoming", "sse.data", &current_event, data.clone()).await;
                                if data.trim() != "[DONE]" && state.ingest(&current_event, &data) {
                                    emitter.emit_ai_telemetry(state.snapshot()).await;
                                }
                            }
                            let final_tel = state.snapshot();
                            emitter.emit_ai_telemetry(final_tel.clone()).await;
                            let req_snap = serde_json::json!({
                                "body": body_text,
                                "endpoint": crate::engine::http::sanitize_endpoint_for_history(&opts.endpoint),
                            })
                            .to_string();
                            let resp_snap = serde_json::json!({
                                "body": final_tel.content_text,
                                "telemetry": final_tel,
                            })
                            .to_string();
                            let _ = storage::with_storage(|db| {
                                db.record_history(&HistoryEntry {
                                    id: uuid::Uuid::new_v4().to_string(),
                                    project_id: opts.project_id.clone(),
                                    asset_rel_path: opts.endpoint.rel_path.clone(),
                                    protocol: ProtocolKind::Aisse,
                                    method_or_rpc: method_str.to_owned(),
                                    target_url: url_str.clone(),
                                    env_name: opts.env_id.clone(),
                                    status_code: status.as_u16() as i32,
                                    status_text: "SSE OK".to_owned(),
                                    duration_ms: final_tel.elapsed_ms as i64,
                                    ttft_ms: final_tel.ttft_ms as i64,
                                    request_json: req_snap,
                                    response_json: resp_snap,
                                    created_at: storage::now_ms(),
                                })
                            });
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

/// Injects mounted MCP tool definitions into an OpenAI or Anthropic JSON request body.
pub fn inject_mcp_tools_into_body(body: &mut Value, adapter: &str, tools: &[McpToolSnapshot]) {
    let Some(obj) = body.as_object_mut() else {
        return;
    };
    let formatted: Vec<Value> = tools
        .iter()
        .map(|t| {
            let schema: Value = serde_json::from_str(&t.input_schema_json)
                .unwrap_or_else(|_| json!({ "type": "object", "properties": {} }));
            if adapter == "anthropic" {
                json!({
                    "name": t.name,
                    "description": t.description,
                    "input_schema": schema
                })
            } else {
                json!({
                    "type": "function",
                    "function": {
                        "name": t.name,
                        "description": t.description,
                        "parameters": schema
                    }
                })
            }
        })
        .collect();

    if let Some(existing) = obj.get_mut("tools").and_then(Value::as_array_mut) {
        existing.extend(formatted);
    } else {
        obj.insert("tools".to_owned(), Value::Array(formatted));
    }
}

/// Incremental semantic aggregator across OpenAI, Anthropic, Gemini, Ollama, and Generic SSE.
struct AiStreamAggregator {
    adapter: String,
    start_time: Instant,
    first_token_at: Option<Instant>,
    ttft_ms: u64,
    chunk_tokens_est: u32,
    prompt_tokens: u32,
    reasoning_tokens: u32,
    completion_tokens: u32,
    total_tokens: u32,
    reasoning_text: String,
    content_text: String,
    tool_calls: Vec<AiToolCallItem>,
}

impl AiStreamAggregator {
    fn new(adapter: String, start_time: Instant) -> Self {
        Self {
            adapter,
            start_time,
            first_token_at: None,
            ttft_ms: 0,
            chunk_tokens_est: 0,
            prompt_tokens: 0,
            reasoning_tokens: 0,
            completion_tokens: 0,
            total_tokens: 0,
            reasoning_text: String::new(),
            content_text: String::new(),
            tool_calls: Vec::new(),
        }
    }

    fn mark_token(&mut self) {
        if self.first_token_at.is_none() {
            let now = Instant::now();
            self.first_token_at = Some(now);
            self.ttft_ms = now.duration_since(self.start_time).as_millis().max(1) as u64;
        }
        self.chunk_tokens_est += 1;
    }

    fn ingest(&mut self, event_name: &str, data: &str) -> bool {
        let Ok(v) = serde_json::from_str::<Value>(data) else {
            if self.adapter == "generic" && !data.is_empty() {
                self.mark_token();
                self.content_text.push_str(data);
                self.content_text.push('\n');
                return true;
            }
            return false;
        };

        let mut changed = false;

        // OpenAI Chat Completions (`choices[0].delta`)
        if let Some(delta) = v.pointer("/choices/0/delta") {
            if let Some(r) = delta
                .get("reasoning_content")
                .or_else(|| delta.get("reasoning"))
                .and_then(Value::as_str)
            {
                if !r.is_empty() {
                    self.mark_token();
                    self.reasoning_text.push_str(r);
                    changed = true;
                }
            }
            if let Some(c) = delta.get("content").and_then(Value::as_str) {
                if !c.is_empty() {
                    self.mark_token();
                    self.content_text.push_str(c);
                    changed = true;
                }
            }
            if let Some(tcs) = delta.get("tool_calls").and_then(Value::as_array) {
                for tc in tcs {
                    self.mark_token();
                    let idx = tc.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
                    while self.tool_calls.len() <= idx {
                        self.tool_calls.push(AiToolCallItem::default());
                    }
                    let slot = &mut self.tool_calls[idx];
                    if let Some(id) = tc.get("id").and_then(Value::as_str) {
                        slot.id = id.to_owned();
                    }
                    if let Some(name) = tc.pointer("/function/name").and_then(Value::as_str) {
                        slot.name.push_str(name);
                    }
                    if let Some(args) = tc.pointer("/function/arguments").and_then(Value::as_str) {
                        slot.arguments_json.push_str(args);
                    }
                    changed = true;
                }
            }
        }

        // OpenAI Responses API (`response.output_text.delta` / `response.reasoning_summary_text.delta`)
        if event_name == "response.output_text.delta"
            || v.get("type").and_then(Value::as_str) == Some("response.output_text.delta")
        {
            if let Some(d) = v.get("delta").and_then(Value::as_str) {
                self.mark_token();
                self.content_text.push_str(d);
                changed = true;
            }
        }
        if event_name.contains("reasoning") && v.get("delta").and_then(Value::as_str).is_some() {
            if let Some(d) = v.get("delta").and_then(Value::as_str) {
                self.mark_token();
                self.reasoning_text.push_str(d);
                changed = true;
            }
        }

        // Anthropic Messages SSE (`content_block_start`, `content_block_delta`)
        if let Some(ev_type) = v.get("type").and_then(Value::as_str) {
            match ev_type {
                "content_block_delta" => {
                    if let Some(d) = v.get("delta") {
                        match d.get("type").and_then(Value::as_str) {
                            Some("text_delta") => {
                                if let Some(t) = d.get("text").and_then(Value::as_str) {
                                    self.mark_token();
                                    self.content_text.push_str(t);
                                    changed = true;
                                }
                            }
                            Some("thinking_delta") => {
                                if let Some(t) = d.get("thinking").and_then(Value::as_str) {
                                    self.mark_token();
                                    self.reasoning_text.push_str(t);
                                    changed = true;
                                }
                            }
                            Some("input_json_delta") => {
                                if let Some(pj) = d.get("partial_json").and_then(Value::as_str) {
                                    if let Some(last) = self.tool_calls.last_mut() {
                                        last.arguments_json.push_str(pj);
                                        changed = true;
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                }
                "content_block_start" => {
                    if let Some(cb) = v.get("content_block") {
                        if cb.get("type").and_then(Value::as_str) == Some("tool_use") {
                            self.tool_calls.push(AiToolCallItem {
                                id: cb.get("id").and_then(Value::as_str).unwrap_or("").to_owned(),
                                name: cb.get("name").and_then(Value::as_str).unwrap_or("").to_owned(),
                                arguments_json: String::new(),
                            });
                            changed = true;
                        }
                    }
                }
                _ => {}
            }
        }

        // Google Gemini (`candidates[0].content.parts[*]`)
        if let Some(parts) = v
            .pointer("/candidates/0/content/parts")
            .and_then(Value::as_array)
        {
            for p in parts {
                if let Some(t) = p.get("text").and_then(Value::as_str) {
                    self.mark_token();
                    if p.get("thought").and_then(Value::as_bool) == Some(true) {
                        self.reasoning_text.push_str(t);
                    } else {
                        self.content_text.push_str(t);
                    }
                    changed = true;
                }
                if let Some(fc) = p.get("functionCall") {
                    self.mark_token();
                    self.tool_calls.push(AiToolCallItem {
                        id: format!("fc_{}", self.tool_calls.len()),
                        name: fc.get("name").and_then(Value::as_str).unwrap_or("").to_owned(),
                        arguments_json: fc
                            .get("args")
                            .map(|a| a.to_string())
                            .unwrap_or_else(|| "{}".to_owned()),
                    });
                    changed = true;
                }
            }
        }

        // Ollama NDJSON (`message.content` or `response`)
        if self.adapter == "ollama" {
            if let Some(c) = v
                .pointer("/message/content")
                .or_else(|| v.get("response"))
                .and_then(Value::as_str)
            {
                if !c.is_empty() {
                    self.mark_token();
                    self.content_text.push_str(c);
                    changed = true;
                }
            }
        }

        // Token usage (OpenAI / Anthropic / Gemini)
        if let Some(usage) = v.get("usage").or_else(|| v.get("usageMetadata")) {
            if let Some(pt) = usage
                .get("prompt_tokens")
                .or_else(|| usage.get("input_tokens"))
                .or_else(|| usage.get("promptTokenCount"))
                .and_then(Value::as_u64)
            {
                self.prompt_tokens = pt as u32;
                changed = true;
            }
            if let Some(ct) = usage
                .get("completion_tokens")
                .or_else(|| usage.get("output_tokens"))
                .or_else(|| usage.get("candidatesTokenCount"))
                .and_then(Value::as_u64)
            {
                self.completion_tokens = ct as u32;
                changed = true;
            }
            if let Some(rt) = usage
                .pointer("/completion_tokens_details/reasoning_tokens")
                .or_else(|| usage.get("thoughtsTokenCount"))
                .and_then(Value::as_u64)
            {
                self.reasoning_tokens = rt as u32;
                changed = true;
            }
            if let Some(tt) = usage
                .get("total_tokens")
                .or_else(|| usage.get("totalTokenCount"))
                .and_then(Value::as_u64)
            {
                self.total_tokens = tt as u32;
                changed = true;
            }
        }

        changed
    }

    fn snapshot(&self) -> AiTelemetry {
        let elapsed_ms = self.start_time.elapsed().as_millis().max(1) as u64;
        let gen_secs = self
            .first_token_at
            .map(|t| t.elapsed().as_secs_f64().max(0.01))
            .unwrap_or(elapsed_ms as f64 / 1000.0);
        let eff_completion = if self.completion_tokens > 0 {
            self.completion_tokens
        } else {
            self.chunk_tokens_est
        };
        let total = if self.total_tokens > 0 {
            self.total_tokens
        } else {
            self.prompt_tokens + eff_completion
        };
        let tps = (eff_completion as f64 / gen_secs * 10.0).round() / 10.0;

        AiTelemetry {
            ttft_ms: self.ttft_ms,
            tps,
            prompt_tokens: self.prompt_tokens,
            reasoning_tokens: self.reasoning_tokens,
            completion_tokens: eff_completion,
            total_tokens: total,
            elapsed_ms,
            reasoning_text: self.reasoning_text.clone(),
            content_text: self.content_text.clone(),
            tool_calls: self.tool_calls.clone(),
        }
    }
}
