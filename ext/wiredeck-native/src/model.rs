//! Shared data models exported to TSX (`#[derive(JsObject)]` / `#[derive(PropEnum)]`)
//! and serialized to YAML/SQLite.

use std::collections::BTreeMap;

use nsh_core::prelude::*;
use serde::{Deserialize, Serialize};

/// Supported protocol kind for an endpoint asset.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "lowercase")]
pub enum ProtocolKind {
    /// HTTP / REST / GraphQL request.
    #[default]
    Http,
    /// WebSocket full-duplex connection.
    Ws,
    /// AI SSE streaming endpoint (LLM / generic EventStream).
    Aisse,
    /// Model Context Protocol server & client inspector.
    Mcp,
    /// gRPC unary or streaming RPC.
    Grpc,
}

impl ProtocolKind {
    /// Returns the short canonical string name.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Http => "http",
            Self::Ws => "ws",
            Self::Aisse => "aisse",
            Self::Mcp => "mcp",
            Self::Grpc => "grpc",
        }
    }

    /// Parses a protocol string.
    pub fn from_str_lossy(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "ws" | "websocket" => Self::Ws,
            "aisse" | "sse" | "ai_sse" => Self::Aisse,
            "mcp" => Self::Mcp,
            "grpc" => Self::Grpc,
            _ => Self::Http,
        }
    }
}

/// Lifecycle status tag of an endpoint specification.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "lowercase")]
pub enum EndpointStatus {
    /// Spec is being designed.
    Designing,
    /// Under active development.
    #[default]
    Developing,
    /// Released to consumers.
    Released,
    /// Deprecated endpoint.
    Deprecated,
}

impl EndpointStatus {
    /// Lowercase string label.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Designing => "designing",
            Self::Developing => "developing",
            Self::Released => "released",
            Self::Deprecated => "deprecated",
        }
    }
}

/// Key-value parameter carrying both runtime debug values and specification metadata.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct KvParam {
    /// Parameter key / header name.
    #[prop(default)]
    pub key: String,
    /// Debug value (may contain `{{var}}` templates).
    #[prop(default)]
    pub value: String,
    /// Whether this entry is sent during execution.
    #[prop(default)]
    pub enabled: bool,
    /// Schema type: `"string"`, `"integer"`, `"number"`, `"boolean"`, `"enum"`.
    #[prop(default)]
    pub param_type: String,
    /// Whether the specification marks this parameter as required.
    #[prop(default)]
    pub required: bool,
    /// Human-readable specification description.
    #[prop(default)]
    pub description: String,
    /// Documentation example value.
    #[prop(default)]
    pub example: String,
    /// Allowed enum values when `param_type` is `"enum"` or constrained.
    #[prop(default)]
    pub enum_values: Vec<String>,
}

impl KvParam {
    /// Convenience constructor for a simple enabled string parameter.
    pub fn simple(key: impl Into<String>, value: impl Into<String>) -> Self {
        Self {
            key: key.into(),
            value: value.into(),
            enabled: true,
            param_type: "string".to_owned(),
            ..Self::default()
        }
    }
}

/// Authentication configuration (supports folder/project inheritance).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct AuthConfig {
    /// `"inherit"`, `"none"`, `"bearer"`, `"basic"`, `"apiKey"`.
    #[prop(default)]
    pub auth_type: String,
    /// Bearer token template.
    #[prop(default)]
    pub token: String,
    /// Basic auth username.
    #[prop(default)]
    pub username: String,
    /// Basic auth password.
    #[prop(default)]
    pub password: String,
    /// API key header/query name.
    #[prop(default)]
    pub api_key_name: String,
    /// API key value.
    #[prop(default)]
    pub api_key_value: String,
    /// `"header"` or `"query"`.
    #[prop(default)]
    pub api_key_in: String,
}

/// Declarative post-response variable extraction rule.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct ExtractRule {
    /// Target runtime variable name.
    #[prop(default)]
    pub var_name: String,
    /// `"body.jsonpath"`, `"header"`, or `"status"`.
    #[prop(default)]
    pub source: String,
    /// Extraction expression (e.g. `$.order_id` or header name).
    #[prop(default)]
    pub expr: String,
}

/// Declarative assertion rule evaluated in Rust after execution.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct AssertionRule {
    /// Human-readable rule label.
    #[prop(default)]
    pub name: String,
    /// Expression (e.g. `status == 200`, `latency_ms < 500`, `$.order_id != null`).
    #[prop(default)]
    pub expr: String,
    /// Whether this assertion runs.
    #[prop(default)]
    pub enabled: bool,
}

/// Pre/post execution pipeline configuration.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct PipelineSpec {
    /// Declarative variable extraction rules.
    #[prop(default)]
    pub extract: Vec<ExtractRule>,
    /// Declarative response assertions.
    #[prop(default)]
    pub assertions: Vec<AssertionRule>,
    /// Optional JS pre-request script (`wd.*` / `pm.*`).
    #[prop(default)]
    pub pre_script: String,
    /// Optional JS post-response script (`wd.*` / `pm.*`).
    #[prop(default)]
    pub post_script: String,
}

/// Named saved debug test case attached to an endpoint specification.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct SavedCase {
    /// Stable unique case ID within the endpoint.
    #[prop(default)]
    pub id: String,
    /// Display name (e.g. `"✅ 正常 Web 下单"`).
    #[prop(default)]
    pub name: String,
    /// Case-specific path parameter overrides.
    #[prop(default)]
    pub path_params: Vec<KvParam>,
    /// Case-specific header overrides.
    #[prop(default)]
    pub headers: Vec<KvParam>,
    /// Case-specific query overrides.
    #[prop(default)]
    pub query: Vec<KvParam>,
    /// Empty for older cases that inherit the endpoint's encoding.
    #[prop(default)]
    pub body_type: String,
    /// Case-specific request payload.
    #[prop(default)]
    pub body: String,
    /// Case-specific template variable overrides.
    #[prop(default)]
    pub variables: BTreeMap<String, String>,
    /// Case-specific assertion overrides.
    #[prop(default)]
    pub assertions: Vec<AssertionRule>,
}

/// WebSocket send preset or server push event specification.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct WsEventSpec {
    /// Event identifier.
    #[prop(default)]
    pub id: String,
    /// Human-readable event title.
    #[prop(default)]
    pub name: String,
    /// `"send"` (client preset) or `"receive"` (server push matcher).
    #[prop(default)]
    pub direction: String,
    /// Optional matcher expression for incoming frames (e.g. `$.event == "order.status_changed"`).
    #[prop(default)]
    pub match_expr: String,
    /// Payload format (`"json"`, `"text"`, `"hex"`, `"protobuf"`).
    #[prop(default)]
    pub format: String,
    /// Documentation description.
    #[prop(default)]
    pub description: String,
    /// Optional JSON Schema text.
    #[prop(default)]
    pub schema_json: String,
    /// Example / default preset payload.
    #[prop(default)]
    pub example: String,
}

/// Reference mounting a project MCP server into an AI SSE request.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct McpMountSpec {
    /// Relative path to `.mcp.yaml` within the project.
    #[prop(default)]
    pub mcp_rel_path: String,
    /// `"auto"`, `"confirm"`, or `"manual"`.
    #[prop(default)]
    pub execution_mode: String,
    /// Optional allow-list of tool names (empty = all tools).
    #[prop(default)]
    pub allowed_tools: Vec<String>,
}

/// Offline documentation snapshot of a discovered MCP tool.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct McpToolSnapshot {
    /// Tool name.
    #[prop(default)]
    pub name: String,
    /// Tool description.
    #[prop(default)]
    pub description: String,
    /// JSON Schema of tool arguments.
    #[prop(default)]
    pub input_schema_json: String,
}

/// Unified endpoint document covering HTTP, WebSocket, AI SSE, MCP, and gRPC.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct EndpointDoc {
    /// Relative file path inside the project (empty for Scratchpad).
    #[prop(default)]
    pub rel_path: String,
    /// Parent folder relative path (e.g. `"collections/order"`).
    #[prop(default)]
    pub folder_path: String,
    /// Protocol kind.
    #[prop(default)]
    pub kind: ProtocolKind,
    /// Display name.
    #[prop(default)]
    pub name: String,
    /// Lifecycle status tag.
    #[prop(default)]
    pub status: EndpointStatus,
    /// Categorization tags.
    #[prop(default)]
    pub tags: Vec<String>,
    /// Environment service key (e.g. `"default"`, `"ai_gateway"`, `"quote_ws"`, `"order_grpc"`).
    #[prop(default)]
    pub service: String,
    /// HTTP method (`"GET"`, `"POST"`, etc.) or RPC verb.
    #[prop(default)]
    pub method: String,
    /// Relative path or full URL override.
    #[prop(default)]
    pub path: String,
    /// Markdown specification description.
    #[prop(default)]
    pub description: String,
    /// Authentication configuration.
    #[prop(default)]
    pub auth: AuthConfig,
    /// Headers / handshake headers / gRPC metadata.
    #[prop(default)]
    pub headers: Vec<KvParam>,
    /// URL path parameters (e.g. `{id}` or `:id` placeholders).
    #[prop(default)]
    pub path_params: Vec<KvParam>,
    /// Query parameters or prompt variables.
    #[prop(default)]
    pub query: Vec<KvParam>,
    /// HTTP body editor and encoding (legacy "form" means URL-encoded).
    #[prop(default)]
    pub body_type: String,
    /// Default request body / template / sample message.
    #[prop(default)]
    pub body: String,
    /// Optional `$ref` path to a shared schema in `schemas/`.
    #[prop(default)]
    pub body_schema_ref: String,
    /// Inline or resolved JSON Schema string for request body.
    #[prop(default)]
    pub body_schema_json: String,
    /// Map of status code (e.g. `"200"`, `"409"`) to JSON Schema text.
    #[prop(default)]
    pub response_schemas: BTreeMap<String, String>,
    /// Original schemas where the editor has expanded references. Keys are
    /// "body" or a response status. Only needed when exporting saved specs.
    #[serde(skip)]
    #[prop(default)]
    pub source_schemas: BTreeMap<String, String>,
    /// Pre/post extraction, assertions, and scripts.
    #[prop(default)]
    pub pipeline: PipelineSpec,
    /// Saved named debug cases.
    #[prop(default)]
    pub cases: Vec<SavedCase>,

    // --- WebSocket fields ---
    /// WebSocket subprotocols.
    #[prop(default)]
    pub ws_subprotocols: Vec<String>,
    /// Heartbeat interval in milliseconds (0 disables heartbeat).
    #[prop(default)]
    pub ws_heartbeat_ms: u32,
    /// Custom heartbeat payload (empty sends protocol Ping frame).
    #[prop(default)]
    pub ws_heartbeat_payload: String,
    /// Send presets & server push event definitions.
    #[prop(default)]
    pub ws_events: Vec<WsEventSpec>,

    // --- AI SSE fields ---
    /// `"openai-chat"`, `"openai-responses"`, `"anthropic"`, `"gemini"`, `"ollama"`, `"generic"`.
    #[prop(default)]
    pub ai_adapter: String,
    /// Mounted MCP servers for automatic tool injection & execution.
    #[prop(default)]
    pub ai_mcp_mounts: Vec<McpMountSpec>,
    /// Benchmark Markdown output for regression DiffView comparison.
    #[prop(default)]
    pub ai_benchmark_output: String,

    // --- MCP fields ---
    /// `"stdio"`, `"streamable_http"`, or `"sse"`.
    #[prop(default)]
    pub mcp_transport_type: String,
    /// Executable command for `stdio` transport.
    #[prop(default)]
    pub mcp_command: String,
    /// Command arguments for `stdio` transport.
    #[prop(default)]
    pub mcp_args: Vec<String>,
    /// Working directory for `stdio` transport.
    #[prop(default)]
    pub mcp_cwd: String,
    /// Remote HTTP endpoint URL for `streamable_http` / `sse` transport.
    #[prop(default)]
    pub mcp_url: String,
    /// Extra environment variables passed to the MCP subprocess.
    #[prop(default)]
    pub mcp_env: BTreeMap<String, String>,
    /// Required environment variable documentation entries.
    #[prop(default)]
    pub mcp_required_env: Vec<KvParam>,
    /// Offline documentation snapshot of discovered MCP tools.
    #[prop(default)]
    pub mcp_tools_snapshot: Vec<McpToolSnapshot>,

    // --- gRPC fields ---
    /// `"proto_file"` or `"reflection"`.
    #[prop(default)]
    pub grpc_schema_mode: String,
    /// Relative `.proto` file path inside configured `proto_dirs`.
    #[prop(default)]
    pub grpc_proto_file: String,
    /// Fully qualified gRPC service name (e.g. `"order.v1.OrderService"`).
    #[prop(default)]
    pub grpc_service: String,
    /// Method name (e.g. `"WatchOrder"`).
    #[prop(default)]
    pub grpc_method: String,
    /// `"unary"`, `"server_streaming"`, `"client_streaming"`, or `"bidi_streaming"`.
    #[prop(default)]
    pub grpc_call_type: String,
}

/// Folder metadata (`_folder.yaml`) supporting inheritance of service, auth, and headers.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct FolderDoc {
    /// Relative folder path (e.g. `"collections/order"`).
    #[prop(default)]
    pub rel_path: String,
    /// Display name.
    #[prop(default)]
    pub name: String,
    /// Folder description.
    #[prop(default)]
    pub description: String,
    /// Sort order weight.
    #[prop(default)]
    pub order: i32,
    /// Default environment service key for child endpoints.
    #[prop(default)]
    pub service: String,
    /// Optional URL path prefix inherited by child endpoints (e.g. `"/api/v1"`).
    #[prop(default)]
    pub path_prefix: String,
    /// Default authentication for child endpoints.
    #[prop(default)]
    pub auth: AuthConfig,
    /// Inherited headers for child endpoints.
    #[prop(default)]
    pub headers: Vec<KvParam>,
    /// Inherited query parameters for child endpoints.
    #[prop(default)]
    pub query: Vec<KvParam>,
    /// Folder-level pipeline (pre/post scripts & common assertions).
    #[prop(default)]
    pub pipeline: PipelineSpec,
}

/// Per-environment network policy (proxy, TLS verification, timeout).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct EnvNetworkConfig {
    /// `"direct"`, `"system"`, `"http://..."`, or `"socks5://..."`.
    #[prop(default)]
    pub proxy: String,
    /// Skip TLS certificate verification (useful for local/staging self-signed certs).
    #[prop(default)]
    pub insecure_tls: bool,
    /// Request timeout in milliseconds (0 defaults to 30000).
    #[prop(default)]
    pub timeout_ms: u32,
}

/// Environment document (`environments/<id>.yaml`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct EnvironmentDoc {
    /// Environment slug/file stem (`"local"`, `"staging"`, `"prod"`).
    #[prop(default)]
    pub id: String,
    /// Human-readable display name.
    #[prop(default)]
    pub name: String,
    /// Badge accent color (CSS hex).
    #[prop(default)]
    pub color: String,
    /// Network policy bound to this environment.
    #[prop(default)]
    pub network: EnvNetworkConfig,
    /// Multi-service base URLs (`default`, `ai_gateway`, `quote_ws`, `order_grpc`, ...).
    #[prop(default)]
    pub services: BTreeMap<String, String>,
    /// Team-shared variables.
    #[prop(default)]
    pub variables: BTreeMap<String, String>,
}

/// Shared reusable JSON Schema model (`schemas/*.schema.yaml`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct SchemaDoc {
    /// Relative path inside project (`"schemas/CreateOrderReq.schema.yaml"`).
    #[prop(default)]
    pub rel_path: String,
    /// Model name.
    #[prop(default)]
    pub name: String,
    /// Model description.
    #[prop(default)]
    pub description: String,
    /// Pretty JSON Schema string.
    #[prop(default)]
    pub schema_json: String,
}

/// Resolved variable entry with layer provenance for editor autocomplete and hover.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct ResolvedVariable {
    /// Variable key.
    #[prop(default)]
    pub key: String,
    /// Resolved value.
    #[prop(default)]
    pub value: String,
    /// Provenance layer: `"runtime"`, `"secret"`, `"environment"`, `"global"`, `"case"`.
    #[prop(default)]
    pub source: String,
    /// Whether this variable originates from `.env.local` secrets.
    #[prop(default)]
    pub secret: bool,
}

/// Recent project record stored in SQLite.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct RecentProject {
    /// Stable project ID.
    #[prop(default)]
    pub id: String,
    /// Display name.
    #[prop(default)]
    pub name: String,
    /// Absolute directory path on disk.
    #[prop(default)]
    pub root_path: String,
    /// Last active environment ID.
    #[prop(default)]
    pub active_env: String,
    /// Last opened Unix timestamp (ms).
    #[prop(default)]
    pub last_opened_at: i64,
}

/// Complete loaded project state sent to the TSX workbench.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct ProjectData {
    /// Stable project ID.
    #[prop(default)]
    pub id: String,
    /// Project display name.
    #[prop(default)]
    pub name: String,
    /// Project API version string (e.g. `"1.0.0"`), synced to OpenAPI / doc exports.
    #[prop(default)]
    pub version: String,
    /// Absolute project root directory.
    #[prop(default)]
    pub root_path: String,
    /// Project description.
    #[prop(default)]
    pub description: String,
    /// Default environment ID from `project.yaml`.
    #[prop(default)]
    pub default_environment: String,
    /// Currently active environment ID.
    #[prop(default)]
    pub active_environment: String,
    /// Project-level default auth.
    #[prop(default)]
    pub auth: AuthConfig,
    /// Project-level default headers.
    #[prop(default)]
    pub headers: Vec<KvParam>,
    /// Project-level default query parameters.
    #[prop(default)]
    pub query: Vec<KvParam>,
    /// Project-level global variables.
    #[prop(default)]
    pub globals: BTreeMap<String, String>,
    /// Project-level pipeline (pre/post scripts & common assertions).
    #[prop(default)]
    pub pipeline: PipelineSpec,
    /// Configured `.proto` include directories.
    #[prop(default)]
    pub proto_dirs: Vec<String>,
    /// All project environments.
    #[prop(default)]
    pub environments: Vec<EnvironmentDoc>,
    /// Private secrets from `environments/.env.local`.
    #[prop(default)]
    pub local_secrets: BTreeMap<String, String>,
    /// Ephemeral runtime variables from SQLite for active environment.
    #[prop(default)]
    pub runtime_vars: BTreeMap<String, String>,
    /// Merged 4-layer variables with source metadata.
    #[prop(default)]
    pub resolved_variables: Vec<ResolvedVariable>,
    /// Shared schemas (`schemas/*.schema.yaml`).
    #[prop(default)]
    pub schemas: Vec<SchemaDoc>,
    /// Folders (`collections/**/_folder.yaml`).
    #[prop(default)]
    pub folders: Vec<FolderDoc>,
    /// All endpoints (`collections/**/*.*.yaml` and `mcp/*.mcp.yaml`).
    #[prop(default)]
    pub endpoints: Vec<EndpointDoc>,
}

/// Editable project settings payload mapped directly to `project.yaml`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct ProjectSettingsDoc {
    /// Project display name.
    #[prop(default)]
    pub name: String,
    /// API version string (e.g. `"1.0.0"`).
    #[prop(default)]
    pub version: String,
    /// Project Markdown description.
    #[prop(default)]
    pub description: String,
    /// Default environment ID activated when opening the project.
    #[prop(default)]
    pub default_environment: String,
    /// Project-level default authentication.
    #[prop(default)]
    pub auth: AuthConfig,
    /// Project-level inherited headers.
    #[prop(default)]
    pub headers: Vec<KvParam>,
    /// Project-level inherited query parameters.
    #[prop(default)]
    pub query: Vec<KvParam>,
    /// Project-level global variables (lowest precedence layer).
    #[prop(default)]
    pub globals: BTreeMap<String, String>,
    /// Project-level pre/post scripts and common assertions.
    #[prop(default)]
    pub pipeline: PipelineSpec,
    /// Configured `.proto` include directories.
    #[prop(default)]
    pub proto_dirs: Vec<String>,
}

/// Five-stage microsecond timing waterfall.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct TimingWaterfall {
    /// DNS lookup microseconds.
    #[prop(default)]
    #[serde(alias = "dnsUs")]
    pub dns_us: u64,
    /// TCP connect microseconds.
    #[prop(default)]
    #[serde(alias = "tcpUs")]
    pub tcp_us: u64,
    /// TLS handshake microseconds.
    #[prop(default)]
    #[serde(alias = "tlsUs")]
    pub tls_us: u64,
    /// Time to first response header byte microseconds.
    #[prop(default)]
    #[serde(alias = "ttfbUs")]
    pub ttfb_us: u64,
    /// Response body download microseconds.
    #[prop(default)]
    #[serde(alias = "downloadUs")]
    pub download_us: u64,
    /// End-to-end total microseconds.
    #[prop(default)]
    #[serde(alias = "totalUs")]
    pub total_us: u64,
}

/// Contract drift issue between actual JSON response and documented response schema.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct DriftIssue {
    /// JSON field path (e.g. `$.new_flag`).
    #[prop(default)]
    pub path: String,
    /// `"missing_required"`, `"type_mismatch"`, or `"undeclared_field"`.
    #[prop(default)]
    pub issue_type: String,
    /// Documented expectation.
    #[prop(default)]
    pub expected: String,
    /// Observed runtime value/type.
    #[prop(default)]
    pub actual: String,
    /// Human-readable diagnostic summary.
    #[prop(default)]
    pub message: String,
}

/// Editor diagnostic produced by JSON Schema validation.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct SchemaDiagnostic {
    /// Zero-based line number.
    #[prop(default)]
    pub line: u32,
    /// Zero-based column number.
    #[prop(default)]
    pub column: u32,
    /// Diagnostic message.
    #[prop(default)]
    pub message: String,
    /// `"error"` or `"warning"`.
    #[prop(default)]
    pub severity: String,
}

/// Result of evaluating a single assertion rule.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct AssertionResult {
    /// Rule name.
    #[prop(default)]
    pub name: String,
    /// Expression evaluated.
    #[prop(default)]
    pub expr: String,
    /// Whether the assertion passed.
    #[prop(default)]
    pub passed: bool,
    /// Observed left-hand value.
    #[prop(default)]
    pub actual_value: String,
    /// Explanation on failure or pass.
    #[prop(default)]
    pub message: String,
}

/// Result of a unary request-response exchange (HTTP or gRPC Unary).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct UnaryResult {
    /// Recorded SQLite history ID.
    #[prop(default)]
    pub history_id: String,
    /// Protocol kind.
    #[prop(default)]
    pub protocol: ProtocolKind,
    /// Fully resolved request URL / target.
    #[prop(default)]
    pub resolved_url: String,
    /// HTTP status code or gRPC status code (`0` = OK).
    #[prop(default)]
    pub status_code: i32,
    /// Status text (e.g. `"OK"`, `"Not Found"`).
    #[prop(default)]
    pub status_text: String,
    /// Negotiated protocol version (e.g. `"HTTP/1.1"`, `"HTTP/2"`).
    #[prop(default)]
    pub http_version: String,
    /// Connected remote IP:port.
    #[prop(default)]
    pub remote_addr: String,
    /// TLS handshake / certificate summary.
    #[prop(default)]
    pub tls_summary: String,
    /// Five-stage timing waterfall.
    #[prop(default)]
    pub timing: TimingWaterfall,
    /// Response headers / initial metadata.
    #[prop(default)]
    pub headers: Vec<KvParam>,
    /// Response trailers / gRPC trailing metadata.
    #[prop(default)]
    pub trailers: Vec<KvParam>,
    /// Response body text (pretty-formatted JSON when applicable).
    #[prop(default)]
    pub body: String,
    /// Raw byte length of response body.
    #[prop(default)]
    pub size_bytes: u64,
    /// Detected contract drift against documented response schema.
    #[prop(default)]
    pub contract_drift: Vec<DriftIssue>,
    /// Schema inferred purely from the actual JSON response.
    #[prop(default)]
    pub inferred_schema_json: String,
    /// Existing documented schema merged non-destructively with inferred response fields.
    #[prop(default)]
    pub merged_spec_schema_json: String,
    /// Evaluated declarative assertions.
    #[prop(default)]
    pub assertions: Vec<AssertionResult>,
    /// Runtime variables extracted by pipeline extractors.
    #[prop(default)]
    pub extracted_vars: BTreeMap<String, String>,
}

/// Single frame in any stateful stream (WS, AI SSE, MCP, gRPC streaming).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct WireFrame {
    /// Monotonic sequence number starting from 1.
    #[prop(default)]
    pub seq: u64,
    /// Microseconds elapsed since session start.
    #[prop(default)]
    pub timestamp_us: u64,
    /// Microseconds elapsed since previous frame.
    #[prop(default)]
    pub delta_us: u64,
    /// `"outgoing"`, `"incoming"`, or `"system"`.
    #[prop(default)]
    pub direction: String,
    /// `"ws.text"`, `"ws.binary"`, `"sse.data"`, `"ai.reasoning"`, `"ai.content"`, `"ai.tool_call"`, `"mcp.rpc"`, `"mcp.stderr"`, `"grpc.msg"`.
    #[prop(default)]
    pub channel: String,
    /// Name of matched documented event (e.g. WS receive event).
    #[prop(default)]
    pub matched_event: String,
    /// Single-line compact summary for virtualized `<DataTable>`.
    #[prop(default)]
    pub summary: String,
    /// Full decoded payload string.
    #[prop(default)]
    pub payload: String,
    /// Byte length of raw frame payload.
    #[prop(default)]
    pub size_bytes: u32,
}

/// Assembled tool call from an AI SSE stream.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct AiToolCallItem {
    /// Tool call ID assigned by model.
    #[prop(default)]
    pub id: String,
    /// Function / MCP tool name.
    #[prop(default)]
    pub name: String,
    /// Accumulated JSON arguments string.
    #[prop(default)]
    pub arguments_json: String,
}

/// Aggregated AI SSE telemetry and live rendered state.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct AiTelemetry {
    /// Time to first token in milliseconds.
    #[prop(default)]
    pub ttft_ms: u64,
    /// Generation speed in tokens per second.
    #[prop(default)]
    pub tps: f64,
    /// Prompt tokens reported by provider.
    #[prop(default)]
    pub prompt_tokens: u32,
    /// Reasoning/thinking tokens reported by provider.
    #[prop(default)]
    pub reasoning_tokens: u32,
    /// Completion tokens reported or estimated.
    #[prop(default)]
    pub completion_tokens: u32,
    /// Total tokens.
    #[prop(default)]
    pub total_tokens: u32,
    /// Total elapsed milliseconds.
    #[prop(default)]
    pub elapsed_ms: u64,
    /// Accumulated reasoning / thinking Markdown text.
    #[prop(default)]
    pub reasoning_text: String,
    /// Accumulated answer Markdown text.
    #[prop(default)]
    pub content_text: String,
    /// Accumulated tool calls.
    #[prop(default)]
    pub tool_calls: Vec<AiToolCallItem>,
}

/// Coalesced 16ms batch returned by `StreamSession.nextBatch()`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct StreamBatch {
    /// `"connecting"`, `"active"`, `"closed"`, or `"error"`.
    #[prop(default)]
    pub state: String,
    /// Optional error description.
    #[prop(default)]
    pub error: String,
    /// Batch of new frames arrived during the coalescing window.
    #[prop(default)]
    pub frames: Vec<WireFrame>,
    #[prop(default)]
    pub http_response: Option<UnaryResult>,
    #[prop(default)]
    pub body_delta: String,
    #[prop(default)]
    pub received_bytes: u64,
    #[prop(default)]
    pub download_us: u64,
    /// Latest AI SSE telemetry snapshot when streaming AI SSE.
    #[prop(default)]
    pub ai_telemetry: Option<AiTelemetry>,
    /// Discovered MCP tools when connected to an MCP server.
    #[prop(default)]
    pub mcp_tools: Vec<McpToolSnapshot>,
    /// gRPC final status code when stream terminates.
    #[prop(default)]
    pub grpc_status: Option<i32>,
    /// gRPC status message.
    #[prop(default)]
    pub grpc_message: Option<String>,
    /// Trailing metadata headers.
    #[prop(default)]
    pub trailers: Vec<KvParam>,
}

/// Discovered gRPC method metadata from `.proto` or Server Reflection.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct GrpcMethodInfo {
    /// Method name.
    #[prop(default)]
    pub name: String,
    /// `"unary"`, `"server_streaming"`, `"client_streaming"`, or `"bidi_streaming"`.
    #[prop(default)]
    pub call_type: String,
    /// Input message fully qualified name.
    #[prop(default)]
    pub input_type: String,
    /// Output message fully qualified name.
    #[prop(default)]
    pub output_type: String,
    /// Extracted `.proto` doc comment.
    #[prop(default)]
    pub doc_comment: String,
    /// Auto-generated sample JSON payload for the input message.
    #[prop(default)]
    pub sample_json: String,
    /// Field names and descriptions for `<Editor>` autocomplete & hover.
    #[prop(default)]
    pub input_fields: Vec<KvParam>,
}

/// Discovered gRPC service metadata.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct GrpcServiceInfo {
    /// Fully qualified service name.
    #[prop(default)]
    pub full_name: String,
    /// File declaring the service, relative to the proto include root.
    #[prop(default)]
    pub file_name: String,
    /// Extracted service doc comment.
    #[prop(default)]
    pub doc_comment: String,
    /// Methods exposed by this service.
    #[prop(default)]
    pub methods: Vec<GrpcMethodInfo>,
}

/// History summary item from SQLite `execution_history`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct HistoryEntry {
    /// History record ID.
    #[prop(default)]
    pub id: String,
    /// Owning project ID (empty for global Scratchpad).
    #[prop(default)]
    pub project_id: String,
    /// Endpoint relative path.
    #[prop(default)]
    pub asset_rel_path: String,
    /// Protocol kind.
    #[prop(default)]
    pub protocol: ProtocolKind,
    /// Method / RPC name.
    #[prop(default)]
    pub method_or_rpc: String,
    /// Target URL / address.
    #[prop(default)]
    pub target_url: String,
    /// Environment used.
    #[prop(default)]
    pub env_name: String,
    /// Response status code.
    #[prop(default)]
    pub status_code: i32,
    /// Status label.
    #[prop(default)]
    pub status_text: String,
    /// Elapsed milliseconds.
    #[prop(default)]
    pub duration_ms: i64,
    /// AI SSE TTFT in milliseconds.
    #[prop(default)]
    pub ttft_ms: i64,
    /// Request snapshot JSON.
    #[prop(default)]
    pub request_json: String,
    /// Response snapshot JSON.
    #[prop(default)]
    pub response_json: String,
    /// Created Unix timestamp (ms).
    #[prop(default)]
    pub created_at: i64,
}

/// Reconstructed endpoint parameters and response state for replaying a `HistoryEntry`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct HistoryReplayData {
    /// Reconstructed endpoint draft with historical query/path/headers/body/auth parameters.
    #[prop(default)]
    pub endpoint: EndpointDoc,
    /// Reconstructed unary HTTP or gRPC response (when applicable).
    #[prop(default)]
    pub unary_result: Option<UnaryResult>,
    /// Reconstructed AI SSE streaming telemetry & output (when applicable).
    #[prop(default)]
    pub ai_telemetry: Option<AiTelemetry>,
}

/// Preview of a YAML spec update before writing to disk.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct SpecDiffPreview {
    /// Original YAML content on disk.
    #[prop(default)]
    pub old_yaml: String,
    /// Proposed new YAML content after spec sync.
    #[prop(default)]
    pub new_yaml: String,
}

/// Options for advanced Collection Runner execution (M7: folder, cases, concurrency, CSV/JSON dataset).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct CollectionRunOptions {
    /// Project root directory path.
    #[prop(default)]
    pub root_path: String,
    /// Target environment ID.
    #[prop(default)]
    pub env_id: String,
    /// Optional folder prefix filter (empty = run entire project).
    #[prop(default)]
    pub folder_filter: String,
    /// Concurrency level (`<= 1` runs sequentially with variable chaining; `2..=32` runs in parallel).
    #[prop(default)]
    pub concurrency: u32,
    /// Optional inline data-driven dataset (JSON array of objects or CSV rows).
    #[prop(default)]
    pub dataset_text: String,
    /// When true, expands and runs each SavedCase on every endpoint that defines cases.
    #[prop(default)]
    pub run_saved_cases: bool,
}

/// Per-endpoint result in a batch collection run (M7).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct RunnerItemResult {
    /// Endpoint relative path.
    #[prop(default)]
    pub rel_path: String,
    /// Endpoint display name.
    #[prop(default)]
    pub name: String,
    /// Case name run.
    #[prop(default)]
    pub case_name: String,
    /// 1-based data-driven iteration index.
    #[prop(default)]
    pub iteration: u32,
    /// Whether execution succeeded and all assertions passed.
    #[prop(default)]
    pub passed: bool,
    /// HTTP/gRPC status code.
    #[prop(default)]
    pub status_code: i32,
    /// Elapsed milliseconds.
    #[prop(default)]
    pub duration_ms: u64,
    /// Error message if transport failed.
    #[prop(default)]
    pub error: String,
    /// Assertion results.
    #[prop(default)]
    pub assertions: Vec<AssertionResult>,
}

/// Aggregate report of a Collection Runner execution (M7).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct CollectionRunReport {
    /// Total executed items.
    #[prop(default)]
    pub total: u32,
    /// Passed items.
    #[prop(default)]
    pub passed: u32,
    /// Failed items.
    #[prop(default)]
    pub failed: u32,
    /// Total wall-clock duration in milliseconds.
    #[prop(default)]
    pub total_duration_ms: u64,
    /// Average item latency in milliseconds.
    #[prop(default)]
    pub avg_ms: u64,
    /// 50th percentile latency in milliseconds.
    #[prop(default)]
    pub p50_ms: u64,
    /// 95th percentile latency in milliseconds.
    #[prop(default)]
    pub p95_ms: u64,
    /// 99th percentile latency in milliseconds.
    #[prop(default)]
    pub p99_ms: u64,
    /// Number of dataset iterations executed.
    #[prop(default)]
    pub iterations: u32,
    /// Detailed per-item results.
    #[prop(default)]
    pub items: Vec<RunnerItemResult>,
}

/// Input bundle passed when invoking a protocol request from TSX.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct ExecuteRequestOptions {
    /// Project root path (empty for Scratchpad).
    #[prop(default)]
    pub project_root: String,
    /// Project ID (empty for Scratchpad).
    #[prop(default)]
    pub project_id: String,
    /// Active environment ID.
    #[prop(default)]
    pub env_id: String,
    /// Effective endpoint state (including any local draft edits).
    #[prop(default)]
    pub endpoint: EndpointDoc,
    /// Optional extra variables (e.g. from pre-request JS script or active case).
    #[prop(default)]
    pub extra_vars: BTreeMap<String, String>,
    /// Optional MCP tools JSON array to inject into AI SSE requests.
    #[prop(default)]
    pub injected_mcp_tools: Vec<McpToolSnapshot>,
}

/// Global proxy settings persisted in SQLite and inherited when an environment sets `proxy: "global"`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct GlobalProxyConfig {
    /// `"direct"`, `"system"`, `"http"`, or `"socks5"`.
    #[prop(default)]
    pub mode: String,
    /// Proxy server URL (`http://127.0.0.1:7890`, `socks5://127.0.0.1:1080`, or `host:port`).
    #[prop(default)]
    pub url: String,
    /// Whether proxy authentication is enabled.
    #[prop(default)]
    pub auth_enabled: bool,
    /// Proxy authentication username.
    #[prop(default)]
    pub username: String,
    /// Proxy authentication password.
    #[prop(default)]
    pub password: String,
    /// Comma-separated host bypass patterns (`localhost, 127.0.0.1, ::1, *.local`).
    #[prop(default)]
    pub bypass: String,
}

impl Default for GlobalProxyConfig {
    fn default() -> Self {
        Self {
            mode: "direct".to_owned(),
            url: "http://127.0.0.1:7890".to_owned(),
            auth_enabled: false,
            username: String::new(),
            password: String::new(),
            bypass: "localhost, 127.0.0.1, ::1, *.local".to_owned(),
        }
    }
}

/// Global general request defaults applied across protocols.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct GeneralRequestConfig {
    /// Default request timeout in milliseconds.
    #[prop(default)]
    pub timeout_ms: u32,
    /// Whether HTTP requests automatically follow 3xx redirects.
    #[prop(default)]
    pub follow_redirects: bool,
    /// Maximum HTTP redirect hops (`0..=20`).
    #[prop(default)]
    pub max_redirects: u32,
    /// Whether TLS certificate verification is enforced globally (`false` skips verification globally).
    #[prop(default)]
    pub verify_ssl: bool,
    /// Whether to attach a default `User-Agent` header when absent.
    #[prop(default)]
    pub send_user_agent: bool,
    /// Default `User-Agent` header value.
    #[prop(default)]
    pub default_user_agent: String,
    /// Whether to attach `Cache-Control: no-cache` when absent.
    #[prop(default)]
    pub send_no_cache: bool,
    /// Per-project history retention display limit.
    #[prop(default)]
    pub history_limit: u32,
}

impl Default for GeneralRequestConfig {
    fn default() -> Self {
        Self {
            timeout_ms: 30_000,
            follow_redirects: true,
            max_redirects: 5,
            verify_ssl: true,
            send_user_agent: true,
            default_user_agent: "Wiredeck/0.1.4".to_owned(),
            send_no_cache: false,
            history_limit: 80,
        }
    }
}

/// Custom CA root certificate entry (PEM format).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct CaCertificateEntry {
    /// Unique entry ID.
    #[prop(default)]
    pub id: String,
    /// User-facing label.
    #[prop(default)]
    pub name: String,
    /// Source filename if imported via picker.
    #[prop(default)]
    pub file_name: String,
    /// X.509 PEM certificate text.
    #[prop(default)]
    pub pem_content: String,
    /// Whether this CA root is active during TLS handshakes.
    #[prop(default)]
    pub enabled: bool,
}

/// Domain-scoped client certificate entry for mutual TLS (mTLS).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct ClientCertificateEntry {
    /// Unique entry ID.
    #[prop(default)]
    pub id: String,
    /// Target host or wildcard pattern (e.g. `mtls.example.com` or `*.corp.local`).
    #[prop(default)]
    pub host_pattern: String,
    /// Target port (`0` matches any port).
    #[prop(default)]
    pub port: u32,
    /// Client certificate filename.
    #[prop(default)]
    pub cert_file_name: String,
    /// Client certificate chain PEM text.
    #[prop(default)]
    pub cert_pem: String,
    /// Client private key filename.
    #[prop(default)]
    pub key_file_name: String,
    /// Client private key PEM text (PKCS#8 / PKCS#1 / SEC1).
    #[prop(default)]
    pub key_pem: String,
    /// Whether this mTLS identity is enabled.
    #[prop(default)]
    pub enabled: bool,
}

/// Certificate store settings containing custom CA roots and mTLS client identities.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct CertificateConfig {
    /// Custom trusted CA root certificates.
    #[prop(default)]
    pub ca_certs: Vec<CaCertificateEntry>,
    /// Domain-scoped mTLS client certificates.
    #[prop(default)]
    pub client_certs: Vec<ClientCertificateEntry>,
}

/// Application-wide global settings persisted in local SQLite (`app_settings`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct GlobalSettings {
    /// `"dark"`, `"light"`, or `"system"`.
    #[prop(default)]
    pub theme: String,
    /// UI font scale factor (`0.8..=1.5`, default `1.0`).
    #[prop(default)]
    pub font_scale: f64,
    /// Default workbench mode for newly opened project endpoints (`"blended"`, `"split"`, `"debug"`, `"doc"`).
    #[prop(default)]
    pub default_workbench_mode: String,
    /// UI language tag (`"zh-CN"` or `"en-US"`).
    #[prop(default)]
    pub language: String,
    /// Check GitHub Releases for a new desktop version on startup.
    #[prop(default)]
    pub check_updates_on_startup: bool,
    /// Global proxy configuration.
    #[prop(default)]
    pub proxy: GlobalProxyConfig,
    /// General request defaults.
    #[prop(default)]
    pub request: GeneralRequestConfig,
    /// Custom CA root and client mTLS certificates.
    #[prop(default)]
    pub certificates: CertificateConfig,
    /// Custom keyboard shortcut overrides keyed by action ID.
    #[prop(default)]
    pub shortcuts: BTreeMap<String, String>,
}

impl Default for GlobalSettings {
    fn default() -> Self {
        Self {
            theme: "system".to_owned(),
            font_scale: 1.0,
            default_workbench_mode: "blended".to_owned(),
            language: "zh-CN".to_owned(),
            check_updates_on_startup: true,
            proxy: GlobalProxyConfig::default(),
            request: GeneralRequestConfig::default(),
            certificates: CertificateConfig::default(),
            shortcuts: BTreeMap::new(),
        }
    }
}

impl GlobalSettings {
    /// Normalizes empty or out-of-range fields so settings stay safe across upgrades.
    pub fn normalized(mut self) -> Self {
        match self.theme.trim() {
            "dark" | "light" | "system" => {}
            _ => self.theme = "system".to_owned(),
        }
        if !self.font_scale.is_finite() || self.font_scale <= 0.0 {
            self.font_scale = 1.0;
        } else {
            self.font_scale = self.font_scale.clamp(0.8, 1.5);
        }
        match self.default_workbench_mode.trim() {
            "blended" | "split" | "debug" | "doc" => {}
            _ => self.default_workbench_mode = "blended".to_owned(),
        }
        if self.language.trim().is_empty() {
            self.language = "zh-CN".to_owned();
        }
        match self.proxy.mode.trim() {
            "direct" | "system" | "http" | "socks5" => {}
            _ => self.proxy.mode = "direct".to_owned(),
        }
        self.request.max_redirects = self.request.max_redirects.min(20);
        if self.request.history_limit == 0 {
            self.request.history_limit = 80;
        } else {
            self.request.history_limit = self.request.history_limit.clamp(10, 500);
        }
        self
    }
}

/// Single asset diff item returned by dry-run `InteropApi.previewImport`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct ImportPreviewItem {
    /// Relative path inside the project root (`collections/...`, `schemas/...`, `environments/...`, etc.).
    #[prop(default)]
    pub rel_path: String,
    /// `"endpoint"`, `"schema"`, `"folder"`, `"environment"`, or `"project"`.
    #[prop(default)]
    pub asset_kind: String,
    /// `"added"`, `"modified"`, or `"unchanged"`.
    #[prop(default)]
    pub status: String,
    /// Human-readable display name (endpoint summary, model name, folder name, etc.).
    #[prop(default)]
    pub display_name: String,
    /// Short badge label (`"GET"`, `"POST"`, `"MODEL"`, `"MCP"`, `"ENV"`, `"DIR"`).
    #[prop(default)]
    pub badge: String,
    /// Secondary subtitle (endpoint path or relative file path).
    #[prop(default)]
    pub sub_label: String,
    /// Number of existing Saved Cases preserved when updating a modified endpoint.
    #[prop(default)]
    pub preserved_cases_count: u32,
    /// Existing YAML content on disk (empty for newly added files).
    #[prop(default)]
    pub old_yaml: String,
    /// Proposed YAML content to write upon confirmation.
    #[prop(default)]
    pub new_yaml: String,
}

/// Full dry-run preview report before committing an import to disk.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct ImportPreviewReport {
    /// Import format (`"curl"`, `"openapi"`, `"postman"`, `"mcp"`).
    #[prop(default)]
    pub format: String,
    /// Normalized target folder (`"collections"`, `"collections/order"`, `"mcp"`, etc.).
    #[prop(default)]
    pub target_folder: String,
    /// Count of newly added items.
    #[prop(default)]
    pub added_count: u32,
    /// Count of modified items.
    #[prop(default)]
    pub modified_count: u32,
    /// Count of unchanged items.
    #[prop(default)]
    pub unchanged_count: u32,
    /// Count of data model (`schemas/`) items in the preview.
    #[prop(default)]
    pub schema_count: u32,
    /// All previewed items with old vs proposed YAML.
    #[prop(default)]
    pub items: Vec<ImportPreviewItem>,
}

/// One selected file to write during `InteropApi.commitImportPreview`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct ImportCommitFile {
    /// Project-relative file path.
    #[prop(default)]
    pub rel_path: String,
    /// Proposed YAML text to write.
    #[prop(default)]
    pub new_yaml: String,
}

/// Request payload for committing selected previewed files and recording import history.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct ImportCommitRequest {
    /// Project root directory path.
    #[prop(default)]
    pub root_path: String,
    /// Import format (`"curl"`, `"openapi"`, `"postman"`, `"mcp"`).
    #[prop(default)]
    pub format: String,
    /// Import source mode (`"text"`, `"file"`, `"url"`).
    #[prop(default)]
    pub source_mode: String,
    /// Friendly label (filename, URL, or summary snippet).
    #[prop(default)]
    pub source_label: String,
    /// Source URL when imported via URL.
    #[prop(default)]
    pub source_url: String,
    /// Serialized JSON array of custom headers used when fetching URL.
    #[prop(default)]
    pub source_headers_json: String,
    /// Whether TLS certificate verification was skipped when fetching URL.
    #[prop(default)]
    pub insecure_tls: bool,
    /// Target directory chosen for this import.
    #[prop(default)]
    pub target_folder: String,
    /// Original raw text snapshot for 1-click re-import.
    #[prop(default)]
    pub raw_payload: String,
    /// Selected files to write to disk.
    #[prop(default)]
    pub files: Vec<ImportCommitFile>,
}

/// Summary metadata for a persisted SQLite import history record.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(default)]
pub struct ImportHistoryEntry {
    /// Unique history record ID.
    #[prop(default)]
    pub id: String,
    /// Owning project ID.
    #[prop(default)]
    pub project_id: String,
    /// Import format (`"curl"`, `"openapi"`, `"postman"`, `"mcp"`).
    #[prop(default)]
    pub format: String,
    /// Import source mode (`"text"`, `"file"`, `"url"`).
    #[prop(default)]
    pub source_mode: String,
    /// Friendly label (filename, URL, or summary).
    #[prop(default)]
    pub source_label: String,
    /// Source URL when imported via URL.
    #[prop(default)]
    pub source_url: String,
    /// Serialized JSON array of custom headers for URL re-fetch.
    #[prop(default)]
    pub source_headers_json: String,
    /// Whether TLS check was skipped for URL re-fetch.
    #[prop(default)]
    pub insecure_tls: bool,
    /// Target directory chosen for this import.
    #[prop(default)]
    pub target_folder: String,
    /// Whether a non-empty raw payload snapshot is saved in SQLite.
    #[prop(default)]
    pub has_payload: bool,
    /// Number of added files committed.
    #[prop(default)]
    pub added_count: u32,
    /// Number of modified files committed.
    #[prop(default)]
    pub modified_count: u32,
    /// Number of unchanged files skipped/observed.
    #[prop(default)]
    pub unchanged_count: u32,
    /// Number of schema files committed.
    #[prop(default)]
    pub schema_count: u32,
    /// Unix timestamp in milliseconds.
    #[prop(default)]
    pub created_at: i64,
}
