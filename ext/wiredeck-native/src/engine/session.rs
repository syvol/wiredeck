//! Unified `StreamSession` exposed to TSX (`#[class]`) with a 16ms (~60fps)
//! frame coalescing buffer so high-frequency WS / AI SSE / MCP / gRPC streams
//! never flood the FFI boundary.

use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

use nsh_core::prelude::*;
use tokio::sync::{Mutex, mpsc, oneshot};
use tokio_util::sync::CancellationToken;

use crate::model::{AiTelemetry, KvParam, McpToolSnapshot, StreamBatch, UnaryResult, WireFrame};

/// Commands sent from TSX into an active stream session background task.
pub enum SessionCommand {
    SendText(String),
    HalfClose,
    CallMcpTool {
        tool_name: String,
        arguments_json: String,
        reply: oneshot::Sender<Result<String, String>>,
    },
}

/// Internal events emitted by protocol engines into the coalescer queue.
pub enum SessionEvent {
    Frame(WireFrame),
    State(String, String),
    AiTelemetry(AiTelemetry),
    HttpResponse(Box<UnaryResult>),
    HttpBody(String, u64, u64),
    McpTools(Vec<McpToolSnapshot>),
    GrpcClose {
        status: i32,
        message: String,
        trailers: Vec<KvParam>,
    },
}

/// Shared runtime state backing a [`StreamSession`].
pub struct SessionCore {
    pub cancel: CancellationToken,
    pub cmd_tx: mpsc::Sender<SessionCommand>,
    ev_rx: Mutex<mpsc::Receiver<SessionEvent>>,
    closed: AtomicBool,
}

/// Cloneable emitter passed into background Tokio tasks for emitting frames & state updates.
#[derive(Clone)]
pub struct SessionEmitter {
    ev_tx: mpsc::Sender<SessionEvent>,
    started_at: Instant,
    seq: Arc<AtomicU64>,
    last_us: Arc<AtomicU64>,
}

impl SessionEmitter {
    /// Emits a new [`WireFrame`] with auto-assigned sequence and microsecond deltas.
    pub async fn emit_frame(
        &self,
        direction: &str,
        channel: &str,
        matched_event: &str,
        payload: String,
    ) {
        let seq = self.seq.fetch_add(1, Ordering::Relaxed) + 1;
        let now_us = self.started_at.elapsed().as_micros() as u64;
        let prev_us = self.last_us.swap(now_us, Ordering::Relaxed);
        let delta_us = now_us.saturating_sub(prev_us);
        let size_bytes = payload.len() as u32;
        let summary = truncate_summary(&payload, 140);
        let frame = WireFrame {
            seq,
            timestamp_us: now_us,
            delta_us,
            direction: direction.to_owned(),
            channel: channel.to_owned(),
            matched_event: matched_event.to_owned(),
            summary,
            payload,
            size_bytes,
        };
        let _ = self.ev_tx.send(SessionEvent::Frame(frame)).await;
    }

    /// Emits a lifecycle state transition (`"connecting"`, `"active"`, `"closed"`, `"error"`).
    pub async fn emit_state(&self, state: &str, error: impl Into<String>) {
        let _ = self
            .ev_tx
            .send(SessionEvent::State(state.to_owned(), error.into()))
            .await;
    }

    /// Emits updated AI SSE telemetry & aggregated markdown/thinking/tool calls.
    pub async fn emit_ai_telemetry(&self, telemetry: AiTelemetry) {
        let _ = self.ev_tx.send(SessionEvent::AiTelemetry(telemetry)).await;
    }

    pub async fn emit_http_response(&self, response: UnaryResult) {
        let _ = self.ev_tx.send(SessionEvent::HttpResponse(Box::new(response))).await;
    }

    pub async fn emit_http_body(&self, text: String, bytes: u64, download_start: Instant) {
        let elapsed = download_start.elapsed().as_micros() as u64;
        let _ = self.ev_tx.send(SessionEvent::HttpBody(text, bytes, elapsed)).await;
    }

    /// Emits discovered MCP tools.
    pub async fn emit_mcp_tools(&self, tools: Vec<McpToolSnapshot>) {
        let _ = self.ev_tx.send(SessionEvent::McpTools(tools)).await;
    }

    /// Emits gRPC stream termination status and trailing metadata.
    pub async fn emit_grpc_close(&self, status: i32, message: String, trailers: Vec<KvParam>) {
        let _ = self
            .ev_tx
            .send(SessionEvent::GrpcClose {
                status,
                message,
                trailers,
            })
            .await;
    }
}

fn truncate_summary(text: &str, max_chars: usize) -> String {
    let single_line: String = text
        .chars()
        .map(|c| if c == '\n' || c == '\r' || c == '\t' { ' ' } else { c })
        .take(max_chars + 1)
        .collect();
    if single_line.chars().count() > max_chars {
        let truncated: String = single_line.chars().take(max_chars).collect();
        format!("{truncated}…")
    } else {
        single_line
    }
}

/// Creates a connected `(StreamSession, SessionEmitter, mpsc::Receiver<SessionCommand>, CancellationToken)` tuple.
pub fn create_session_channel() -> (
    StreamSession,
    SessionEmitter,
    mpsc::Receiver<SessionCommand>,
    CancellationToken,
) {
    let (ev_tx, ev_rx) = mpsc::channel::<SessionEvent>(2048);
    let (cmd_tx, cmd_rx) = mpsc::channel::<SessionCommand>(128);
    let cancel = CancellationToken::new();
    let emitter = SessionEmitter {
        ev_tx,
        started_at: Instant::now(),
        seq: Arc::new(AtomicU64::new(0)),
        last_us: Arc::new(AtomicU64::new(0)),
    };
    let core = Arc::new(SessionCore {
        cancel: cancel.clone(),
        cmd_tx,
        ev_rx: Mutex::new(ev_rx),
        closed: AtomicBool::new(false),
    });
    (StreamSession { core }, emitter, cmd_rx, cancel)
}

/// Active stateful stream session for WebSocket, AI SSE, MCP, and gRPC streaming.
#[class]
pub struct StreamSession {
    core: Arc<SessionCore>,
}

impl Drop for StreamSession {
    fn drop(&mut self) {
        self.core.closed.store(true, Ordering::Relaxed);
        self.core.cancel.cancel();
    }
}

impl StreamSession {
    /// Rust-native async helper used in integration tests and internal bridging.
    pub async fn pull_next_batch(&self) -> Option<StreamBatch> {
        pull_batch_from_core(self.core.clone()).await
    }

    /// Rust-native async helper to send a payload frame.
    pub async fn send_text_native(&self, payload: String) -> Result<(), String> {
        self.core
            .cmd_tx
            .send(SessionCommand::SendText(payload))
            .await
            .map_err(|_| "Stream session is already closed".to_owned())
    }

    /// Rust-native async helper to invoke an MCP tool on an active MCP session.
    pub async fn call_mcp_tool_native(
        &self,
        tool_name: String,
        arguments_json: String,
    ) -> Result<String, String> {
        let (tx, rx) = oneshot::channel();
        self.core
            .cmd_tx
            .send(SessionCommand::CallMcpTool {
                tool_name,
                arguments_json,
                reply: tx,
            })
            .await
            .map_err(|_| "MCP session is not active".to_owned())?;
        rx.await
            .map_err(|_| "MCP session dropped tool call response".to_owned())?
    }
}

async fn pull_batch_from_core(core: Arc<SessionCore>) -> Option<StreamBatch> {
    let mut rx = core.ev_rx.lock().await;
    let first = rx.recv().await?;
    let mut batch = StreamBatch {
        state: "active".to_owned(),
        ..StreamBatch::default()
    };
    apply_event(&mut batch, first);

    // Coalesce burst events within a 16ms (~60fps) window (up to 256 events per batch).
    let deadline = tokio::time::Instant::now() + Duration::from_millis(16);
    let mut count = 1usize;
    while count < 256 {
        if batch.state == "closed" || batch.state == "error" {
            // Drain any already-buffered events without waiting.
            match rx.try_recv() {
                Ok(ev) => {
                    apply_event(&mut batch, ev);
                    count += 1;
                }
                Err(_) => break,
            }
            continue;
        }
        match tokio::time::timeout_at(deadline, rx.recv()).await {
            Ok(Some(ev)) => {
                apply_event(&mut batch, ev);
                count += 1;
            }
            Ok(None) => {
                if batch.state == "active" {
                    batch.state = "closed".to_owned();
                }
                break;
            }
            Err(_) => break,
        }
    }
    Some(batch)
}

fn apply_event(batch: &mut StreamBatch, event: SessionEvent) {
    match event {
        SessionEvent::Frame(f) => batch.frames.push(f),
        SessionEvent::State(st, err) => {
            batch.state = st;
            if !err.is_empty() {
                batch.error = err;
            }
        }
        SessionEvent::AiTelemetry(t) => batch.ai_telemetry = Some(t),
        SessionEvent::HttpResponse(response) => batch.http_response = Some(*response),
        SessionEvent::HttpBody(text, bytes, elapsed) => {
            batch.body_delta.push_str(&text);
            batch.received_bytes += bytes;
            batch.download_us = elapsed;
        }
        SessionEvent::McpTools(tools) => batch.mcp_tools = tools,
        SessionEvent::GrpcClose {
            status,
            message,
            trailers,
        } => {
            batch.grpc_status = Some(status);
            batch.grpc_message = Some(message);
            batch.trailers = trailers;
        }
    }
}

#[class]
impl StreamSession {
    /// Pulls the next 16ms-coalesced batch of frames and state updates (`null` once ended).
    pub fn next_batch(&self) -> Result<Later<Option<StreamBatch>>, JsError> {
        let core = self.core.clone();
        Ok(Later::new(async move {
            Ok::<_, JsError>(pull_batch_from_core(core).await)
        }))
    }

    /// Sends a text/JSON message frame (WebSocket, gRPC Client/Bidi stream, or raw MCP JSON-RPC).
    pub fn send(&self, payload: String) -> Result<Later<()>, JsError> {
        let tx = self.core.cmd_tx.clone();
        Ok(Later::new(async move {
            tx.send(SessionCommand::SendText(payload))
                .await
                .map_err(|_| JsError::Error("Stream session is closed".to_owned()))
        }))
    }

    /// Closes the client send half of a gRPC client/bidirectional stream.
    pub fn half_close(&self) -> Result<Later<()>, JsError> {
        let tx = self.core.cmd_tx.clone();
        Ok(Later::new(async move {
            tx.send(SessionCommand::HalfClose)
                .await
                .map_err(|_| JsError::Error("Stream session is closed".to_owned()))
        }))
    }

    /// Invokes a named MCP tool (`tools/call`) on an active MCP session and resolves with the JSON result.
    pub fn call_mcp_tool(
        &self,
        tool_name: String,
        arguments_json: String,
    ) -> Result<Later<String>, JsError> {
        let tx = self.core.cmd_tx.clone();
        Ok(Later::new(async move {
            let (reply_tx, reply_rx) = oneshot::channel();
            tx.send(SessionCommand::CallMcpTool {
                tool_name,
                arguments_json,
                reply: reply_tx,
            })
            .await
            .map_err(|_| JsError::Error("MCP session is closed".to_owned()))?;
            reply_rx
                .await
                .map_err(|_| JsError::Error("MCP tool call cancelled".to_owned()))?
                .map_err(JsError::Error)
        }))
    }

    /// Immediately cancels and closes the stream session.
    pub fn close(&self) {
        self.core.closed.store(true, Ordering::Relaxed);
        self.core.cancel.cancel();
    }
}
