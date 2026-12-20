//! Multi-protocol execution engines (HTTP, WebSocket, AI SSE, MCP, gRPC)
//! and unified `16ms`-coalesced `StreamSession`.

use std::sync::OnceLock;

pub mod aisse;
pub mod body;
pub mod grpc;
pub mod http;
pub mod mcp;
pub mod session;
pub mod transport;
pub mod ws;

static ENGINE_RT: OnceLock<tokio::runtime::Runtime> = OnceLock::new();

/// Returns a usable Tokio runtime handle even when called from NSH's non-Tokio JS thread.
pub fn runtime_handle() -> tokio::runtime::Handle {
    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        return handle;
    }
    ENGINE_RT
        .get_or_init(|| {
            tokio::runtime::Builder::new_multi_thread()
                .worker_threads(4)
                .enable_all()
                .thread_name("wiredeck-io")
                .build()
                .expect("failed to build wiredeck tokio runtime")
        })
        .handle()
        .clone()
}
