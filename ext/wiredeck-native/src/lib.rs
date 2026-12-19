//! Wiredeck native Rust core (`nshm`):
//! YAML workspace & multi-service environment storage, SQLite 3-layer draft/history DB,
//! `$ref` JSON Schema validation & Contract Drift detection, cURL/OpenAPI/MCP interop,
//! and native execution engines for HTTP, WebSocket, AI SSE, MCP, and gRPC.

pub mod engine;
pub mod env;
pub mod interop;
pub mod model;
pub mod pipeline;
pub mod schema;
pub mod storage;
pub mod workspace;

use std::{collections::BTreeMap, path::Path, time::Instant};

use nsh_core::prelude::*;

use crate::{
    engine::session::StreamSession,
    model::{
        CollectionRunReport, EndpointDoc, EnvironmentDoc, ExecuteRequestOptions, GrpcServiceInfo,
        HistoryEntry, KvParam, ProjectData, ProtocolKind, RecentProject, RunnerItemResult,
        SavedCase, SchemaDiagnostic, SchemaDoc, SpecDiffPreview, UnaryResult,
    },
};

/// Native module entry point imported as `wiredeck-native` in TSX.
#[native_module("wiredeck-native")]
fn native(registry: &mut Registry) {
    registry
        .module::<WorkspaceApi>()
        .module::<EngineApi>()
        .module::<InteropApi>()
        .class::<StreamSession>();
}

fn spawn_io<T: JsValue + Send + 'static>(
    fut: impl std::future::Future<Output = Result<T, String>> + Send + 'static,
) -> Later<T> {
    let handle = engine::runtime_handle().spawn(fut);
    Later::new(async move {
        let inner = handle
            .await
            .map_err(|e| JsError::Error(format!("Task panicked: {e}")))?;
        inner.map_err(JsError::Error)
    })
}

// ---------------------------------------------------------------------------
// WorkspaceApi — YAML Projects, Multi-Service Environments, Drafts & Schemas
// ---------------------------------------------------------------------------

/// Project, environment, YAML spec/case, SQLite working draft, and schema operations.
#[module]
pub struct WorkspaceApi;

#[module]
impl WorkspaceApi {
    /// Initializes and opens the most recent project, or seeds & opens the multi-protocol demo project.
    pub fn init_default_project() -> Result<Later<ProjectData>, JsError> {
        Ok(spawn_io(async move {
            let base = storage::app_base_dir();
            let recent = storage::with_storage(|db| db.list_recent_projects()).unwrap_or_default();
            for item in recent {
                let p = Path::new(&item.root_path);
                if p.join("project.yaml").exists() {
                    if let Ok(proj) = workspace::load_project(p, None) {
                        return Ok(proj);
                    }
                }
            }
            let demo = workspace::ensure_demo_project(&base)?;
            workspace::load_project(&demo, None)
        }))
    }

    /// Loads a YAML project directory with an optional active environment ID.
    pub fn load_project(
        root_path: String,
        env_id: Option<String>,
    ) -> Result<Later<ProjectData>, JsError> {
        Ok(spawn_io(async move {
            workspace::load_project(Path::new(&root_path), env_id.as_deref())
        }))
    }

    /// Lists recently opened projects from SQLite.
    pub fn list_recent_projects() -> Result<Vec<RecentProject>, JsError> {
        storage::with_storage(|db| db.list_recent_projects()).map_err(JsError::Error)
    }

    /// Creates and loads a new YAML project at `root_path`.
    pub fn create_project(root_path: String, name: String) -> Result<Later<ProjectData>, JsError> {
        Ok(spawn_io(async move {
            workspace::create_new_project(Path::new(&root_path), &name)
        }))
    }

    /// Switches the active environment for a project and returns refreshed `ProjectData`.
    pub fn switch_environment(
        root_path: String,
        env_id: String,
    ) -> Result<Later<ProjectData>, JsError> {
        Ok(spawn_io(async move {
            let p = Path::new(&root_path);
            let canon = p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
            let _ = storage::with_storage(|db| {
                db.set_active_env(&canon.to_string_lossy(), &env_id)
            });
            workspace::load_project(p, Some(&env_id))
        }))
    }

    /// Saves an environment YAML file (`environments/<id>.yaml`) and reloads project.
    pub fn save_environment(
        root_path: String,
        env_doc: EnvironmentDoc,
    ) -> Result<Later<ProjectData>, JsError> {
        Ok(spawn_io(async move {
            let p = Path::new(&root_path);
            let env_id = env_doc.id.clone();
            workspace::save_environment(p, &env_doc)?;
            workspace::load_project(p, Some(&env_id))
        }))
    }

    /// Saves private secrets to `environments/.env.local` (auto-ignored by `.gitignore`).
    pub fn save_local_secrets(
        root_path: String,
        env_id: String,
        secrets: BTreeMap<String, String>,
    ) -> Result<Later<ProjectData>, JsError> {
        Ok(spawn_io(async move {
            let p = Path::new(&root_path);
            workspace::save_local_secrets(p, &secrets)?;
            workspace::load_project(p, Some(&env_id))
        }))
    }

    /// Sets an ephemeral runtime variable in SQLite (never modifies Git files).
    pub fn set_runtime_var(
        project_id: String,
        env_name: String,
        key: String,
        value: String,
    ) -> Result<(), JsError> {
        storage::with_storage(|db| db.set_runtime_var(&project_id, &env_name, &key, &value, "manual"))
            .map_err(JsError::Error)
    }

    /// Deletes a runtime variable (or clears all when `key` is empty).
    pub fn delete_runtime_var(
        project_id: String,
        env_name: String,
        key: String,
    ) -> Result<(), JsError> {
        storage::with_storage(|db| db.delete_runtime_var(&project_id, &env_name, &key))
            .map_err(JsError::Error)
    }

    /// Persists an unsaved local working draft to SQLite (zero Git pollution).
    pub fn save_working_draft(
        project_id: String,
        rel_path: String,
        case_id: String,
        draft_json: String,
    ) -> Result<(), JsError> {
        storage::with_storage(|db| {
            db.save_working_draft(&project_id, &rel_path, &case_id, &draft_json)
        })
        .map_err(JsError::Error)
    }

    /// Loads a local working draft JSON string from SQLite if present.
    pub fn get_working_draft(
        project_id: String,
        rel_path: String,
        case_id: String,
    ) -> Result<Option<String>, JsError> {
        storage::with_storage(|db| db.get_working_draft(&project_id, &rel_path, &case_id))
            .map_err(JsError::Error)
    }

    /// Discards a local working draft in SQLite.
    pub fn delete_working_draft(
        project_id: String,
        rel_path: String,
        case_id: String,
    ) -> Result<(), JsError> {
        storage::with_storage(|db| db.delete_working_draft(&project_id, &rel_path, &case_id))
            .map_err(JsError::Error)
    }

    /// Saves ONLY a named `SavedCase` into the endpoint's YAML `cases:` section (leaving `spec:` untouched).
    pub fn save_endpoint_case(
        root_path: String,
        rel_path: String,
        saved_case: SavedCase,
        env_id: String,
    ) -> Result<Later<ProjectData>, JsError> {
        Ok(spawn_io(async move {
            let p = Path::new(&root_path);
            workspace::save_endpoint_case(p, &rel_path, &saved_case)?;
            workspace::load_project(p, Some(&env_id))
        }))
    }

    /// Previews old vs proposed YAML before syncing changes to `spec:`.
    pub fn preview_spec_sync(
        root_path: String,
        endpoint: EndpointDoc,
    ) -> Result<SpecDiffPreview, JsError> {
        workspace::preview_spec_sync(Path::new(&root_path), &endpoint).map_err(JsError::Error)
    }

    /// Writes full endpoint specification (`spec:`, metadata, `pipeline`, `cases`) to YAML on disk.
    pub fn save_endpoint_spec(
        root_path: String,
        endpoint: EndpointDoc,
        env_id: String,
    ) -> Result<Later<ProjectData>, JsError> {
        Ok(spawn_io(async move {
            let p = Path::new(&root_path);
            workspace::save_endpoint_spec(p, &endpoint)?;
            workspace::load_project(p, Some(&env_id))
        }))
    }

    /// Deletes an endpoint YAML file and reloads project.
    pub fn delete_endpoint(
        root_path: String,
        rel_path: String,
        env_id: String,
    ) -> Result<Later<ProjectData>, JsError> {
        Ok(spawn_io(async move {
            let p = Path::new(&root_path);
            workspace::delete_endpoint(p, &rel_path)?;
            workspace::load_project(p, Some(&env_id))
        }))
    }

    /// Saves a shared schema YAML model (`schemas/*.schema.yaml`) and reloads project.
    pub fn save_schema(
        root_path: String,
        schema_doc: SchemaDoc,
        env_id: String,
    ) -> Result<Later<ProjectData>, JsError> {
        Ok(spawn_io(async move {
            let p = Path::new(&root_path);
            workspace::save_schema(p, &schema_doc)?;
            workspace::load_project(p, Some(&env_id))
        }))
    }

    /// Validates JSON request body text against a JSON Schema (resolving `$ref` models).
    pub fn validate_body_schema(
        root_path: String,
        json_text: String,
        schema_json: String,
    ) -> Result<Vec<SchemaDiagnostic>, JsError> {
        let schemas = if root_path.is_empty() {
            Vec::new()
        } else {
            workspace::load_project(Path::new(&root_path), None)
                .map(|p| p.schemas)
                .unwrap_or_default()
        };
        Ok(schema::validate_json_against_schema(
            &json_text,
            &schema_json,
            &schemas,
        ))
    }

    /// Extracts field descriptors from a JSON Schema for `<Editor>` autocomplete.
    pub fn extract_schema_fields(
        root_path: String,
        schema_json: String,
    ) -> Result<Vec<KvParam>, JsError> {
        let schemas = if root_path.is_empty() {
            Vec::new()
        } else {
            workspace::load_project(Path::new(&root_path), None)
                .map(|p| p.schemas)
                .unwrap_or_default()
        };
        Ok(schema::extract_schema_fields(&schema_json, &schemas))
    }

    /// Computes the live resolved URL preview (with active multi-service base URL & variables).
    pub fn preview_url(
        root_path: String,
        env_id: String,
        endpoint: EndpointDoc,
    ) -> Result<String, JsError> {
        let project = if root_path.is_empty() {
            ProjectData::default()
        } else {
            workspace::load_project(Path::new(&root_path), Some(&env_id)).unwrap_or_default()
        };
        let (vars, _) = env::resolve_variables(&project, &env_id, &BTreeMap::new());
        Ok(env::resolve_endpoint_url(&endpoint, &project, &env_id, &vars))
    }

    /// Lists execution history records from SQLite.
    pub fn list_history(project_id: String, limit: u32) -> Result<Vec<HistoryEntry>, JsError> {
        storage::with_storage(|db| db.list_history(&project_id, limit)).map_err(JsError::Error)
    }

    /// Clears execution history in SQLite.
    pub fn clear_history(project_id: String) -> Result<(), JsError> {
        storage::with_storage(|db| db.clear_history(&project_id)).map_err(JsError::Error)
    }
}

// ---------------------------------------------------------------------------
// EngineApi — Five Protocol Execution Engines + Collection Runner
// ---------------------------------------------------------------------------

/// Native execution engines for HTTP, WebSocket, AI SSE, MCP, and gRPC.
#[module]
pub struct EngineApi;

#[module]
impl EngineApi {
    /// Executes a unary HTTP / REST / GraphQL request.
    pub fn send_http(options: ExecuteRequestOptions) -> Result<Later<UnaryResult>, JsError> {
        Ok(spawn_io(async move { engine::http::execute_http(options).await }))
    }

    /// Executes a unary gRPC RPC (dynamic JSON <-> Protobuf over HTTP/2).
    pub fn invoke_grpc_unary(options: ExecuteRequestOptions) -> Result<Later<UnaryResult>, JsError> {
        Ok(spawn_io(async move {
            engine::grpc::execute_grpc_unary(options).await
        }))
    }

    /// Discovers gRPC services & methods from `.proto` files (`protox`) or Server Reflection.
    pub fn discover_grpc(
        root_path: String,
        env_id: String,
        endpoint: EndpointDoc,
    ) -> Result<Later<Vec<GrpcServiceInfo>>, JsError> {
        Ok(spawn_io(async move {
            let project = if root_path.is_empty() {
                ProjectData::default()
            } else {
                workspace::load_project(Path::new(&root_path), Some(&env_id))?
            };
            engine::grpc::discover_grpc_services(&project, &env_id, &endpoint).await
        }))
    }

    /// Starts a live `StreamSession` for WebSocket, AI SSE, MCP, or gRPC Streaming.
    pub fn start_stream(options: ExecuteRequestOptions) -> Result<StreamSession, JsError> {
        let session = match options.endpoint.kind {
            ProtocolKind::Ws => engine::ws::start_ws_session(options),
            ProtocolKind::Aisse => engine::aisse::start_aisse_session(options),
            ProtocolKind::Mcp => engine::mcp::start_mcp_session(options),
            ProtocolKind::Grpc => engine::grpc::start_grpc_session(options),
            ProtocolKind::Http => {
                return Err(JsError::Type(
                    "Use EngineApi.sendHttp for unary HTTP requests".to_owned(),
                ));
            }
        };
        Ok(session)
    }

    /// Runs HTTP & Unary gRPC endpoints sequentially for a folder (or entire project) and returns a report.
    pub fn run_collection(
        root_path: String,
        env_id: String,
        folder_filter: String,
    ) -> Result<Later<CollectionRunReport>, JsError> {
        Ok(spawn_io(async move {
            let start = Instant::now();
            let project = workspace::load_project(Path::new(&root_path), Some(&env_id))?;
            let targets: Vec<EndpointDoc> = project
                .endpoints
                .iter()
                .filter(|ep| {
                    matches!(ep.kind, ProtocolKind::Http | ProtocolKind::Grpc)
                        && (folder_filter.is_empty()
                            || ep.folder_path.starts_with(folder_filter.trim_matches('/')))
                })
                .cloned()
                .collect();

            let mut items = Vec::new();
            let mut passed = 0u32;
            let mut failed = 0u32;

            for ep in targets {
                let opts = ExecuteRequestOptions {
                    project_root: root_path.clone(),
                    project_id: project.id.clone(),
                    env_id: env_id.clone(),
                    endpoint: ep.clone(),
                    ..ExecuteRequestOptions::default()
                };
                let res = if ep.kind == ProtocolKind::Grpc {
                    engine::grpc::execute_grpc_unary(opts).await
                } else {
                    engine::http::execute_http(opts).await
                };
                match res {
                    Ok(u) => {
                        let all_ok = u.assertions.iter().all(|a| a.passed)
                            && (ep.kind == ProtocolKind::Grpc && u.status_code == 0
                                || (ep.kind == ProtocolKind::Http
                                    && (200..400).contains(&u.status_code)));
                        if all_ok {
                            passed += 1;
                        } else {
                            failed += 1;
                        }
                        items.push(RunnerItemResult {
                            rel_path: ep.rel_path,
                            name: ep.name,
                            case_name: "Default".to_owned(),
                            passed: all_ok,
                            status_code: u.status_code,
                            duration_ms: u.timing.total_us / 1000,
                            error: String::new(),
                            assertions: u.assertions,
                        });
                    }
                    Err(err) => {
                        failed += 1;
                        items.push(RunnerItemResult {
                            rel_path: ep.rel_path,
                            name: ep.name,
                            case_name: "Default".to_owned(),
                            passed: false,
                            status_code: 0,
                            duration_ms: 0,
                            error: err,
                            assertions: Vec::new(),
                        });
                    }
                }
            }

            Ok(CollectionRunReport {
                total: items.len() as u32,
                passed,
                failed,
                total_duration_ms: start.elapsed().as_millis() as u64,
                items,
            })
        }))
    }
}

// ---------------------------------------------------------------------------
// InteropApi — cURL Parser, OpenAPI Sync, mcpServers Import, Codegen & Docs
// ---------------------------------------------------------------------------

/// Interop utilities: cURL parsing, OpenAPI/MCP import, code generation, Markdown export.
#[module]
pub struct InteropApi;

#[module]
impl InteropApi {
    /// Parses a cURL command into a ready-to-run `EndpointDoc` (auto-detecting AI SSE).
    pub fn parse_curl(raw_curl: String) -> Result<EndpointDoc, JsError> {
        interop::parse_curl(&raw_curl).map_err(JsError::Error)
    }

    /// Imports Claude Desktop / Cursor `mcpServers` JSON into `mcp/*.mcp.yaml`.
    pub fn import_mcp_servers(
        root_path: String,
        raw_json: String,
    ) -> Result<Later<Vec<String>>, JsError> {
        Ok(spawn_io(async move {
            interop::import_mcp_servers_json(Path::new(&root_path), &raw_json)
        }))
    }

    /// Imports OpenAPI 3.0/3.1 JSON or YAML non-destructively (preserving existing cases).
    pub fn import_openapi(
        root_path: String,
        spec_text: String,
    ) -> Result<Later<Vec<String>>, JsError> {
        Ok(spawn_io(async move {
            interop::import_openapi(Path::new(&root_path), &spec_text)
        }))
    }

    /// Generates runnable client code (`curl`, `rust`, `typescript`, `python`, `go`, `grpcurl`).
    pub fn generate_code(
        root_path: String,
        env_id: String,
        endpoint: EndpointDoc,
        lang: String,
    ) -> Result<String, JsError> {
        let project = if root_path.is_empty() {
            ProjectData::default()
        } else {
            workspace::load_project(Path::new(&root_path), Some(&env_id)).unwrap_or_default()
        };
        Ok(interop::generate_code(&endpoint, &project, &env_id, &lang))
    }

    /// Exports the full project specification as a Markdown document.
    pub fn export_markdown(root_path: String) -> Result<String, JsError> {
        let project =
            workspace::load_project(Path::new(&root_path), None).map_err(JsError::Error)?;
        Ok(interop::export_markdown_doc(&project))
    }
}

// ---------------------------------------------------------------------------
// Comprehensive Unit & 5-Protocol Loopback Integration Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use bytes::Bytes;
    use futures_util::{SinkExt, StreamExt};
    use http::{Response, StatusCode};
    use http_body_util::{BodyExt, Full};
    use hyper::service::service_fn;
    use hyper_util::rt::{TokioExecutor, TokioIo};
    use tokio::net::TcpListener;

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("wiredeck-test-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn yaml_workspace_case_vs_spec_and_sqlite_draft_isolation() {
        let root = temp_dir("yaml");
        workspace::seed_demo_project(&root).unwrap();
        let proj = workspace::load_project(&root, Some("staging")).unwrap();

        assert_eq!(proj.name, "Payment Platform API");
        assert_eq!(proj.environments.len(), 3);
        assert_eq!(proj.schemas.len(), 2);
        assert!(proj.endpoints.len() >= 5);

        let http_ep = proj
            .endpoints
            .iter()
            .find(|e| e.kind == ProtocolKind::Http)
            .unwrap();
        let disk_path = root.join(&http_ep.rel_path);
        let original_yaml = std::fs::read_to_string(&disk_path).unwrap();

        // Layer 1: Working draft stored in SQLite must NOT touch disk YAML!
        let db = storage::Storage::open(&root.join("test.db")).unwrap();
        db.save_working_draft(&proj.id, &http_ep.rel_path, "normal_web", r#"{"quantity":999}"#)
            .unwrap();
        assert_eq!(
            db.get_working_draft(&proj.id, &http_ep.rel_path, "normal_web")
                .unwrap()
                .as_deref(),
            Some(r#"{"quantity":999}"#)
        );
        assert_eq!(
            std::fs::read_to_string(&disk_path).unwrap(),
            original_yaml,
            "SQLite working draft must never mutate Git-tracked YAML"
        );

        // Layer 2: Save Case only updates `cases:` while keeping `spec:` description intact
        let new_case = SavedCase {
            id: "vip_order".to_owned(),
            name: "VIP Order".to_owned(),
            body: r#"{"sku_id":"SKU_VIP","quantity":1}"#.to_owned(),
            ..SavedCase::default()
        };
        workspace::save_endpoint_case(&root, &http_ep.rel_path, &new_case).unwrap();
        let reloaded = workspace::load_project(&root, Some("staging")).unwrap();
        let reloaded_ep = reloaded
            .endpoints
            .iter()
            .find(|e| e.rel_path == http_ep.rel_path)
            .unwrap();
        assert!(reloaded_ep.cases.iter().any(|c| c.id == "vip_order"));
        assert!(reloaded_ep.description.contains("Idempotency-Key"));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn env_four_layer_precedence_and_template_functions() {
        let root = temp_dir("env");
        workspace::seed_demo_project(&root).unwrap();
        let mut proj = workspace::load_project(&root, Some("staging")).unwrap();

        // Inject runtime override over environment variable
        proj.runtime_vars
            .insert("tenant_id".to_owned(), "runtime_tenant_override".to_owned());
        let mut extra = BTreeMap::new();
        extra.insert("case_only".to_owned(), "case_val".to_owned());

        let (flat, list) = env::resolve_variables(&proj, "staging", &extra);
        assert_eq!(flat.get("api_version").map(String::as_str), Some("v1")); // global
        assert_eq!(
            flat.get("llm_model").map(String::as_str),
            Some("deepseek-reasoner")
        ); // environment
        assert_eq!(
            flat.get("OPENAI_API_KEY").map(String::as_str),
            Some("sk-demo-replace-me")
        ); // .env.local secret
        assert_eq!(
            flat.get("tenant_id").map(String::as_str),
            Some("runtime_tenant_override")
        ); // runtime wins over env
        assert!(list.iter().any(|v| v.key == "OPENAI_API_KEY" && v.secret));

        let rendered = env::interpolate(
            "id={{$uuid}} b64={{$base64(hello)}} hmac={{$hmacSha256(msg,secret)}}",
            &flat,
        );
        assert!(rendered.contains("b64=aGVsbG8="));
        assert!(rendered.contains("hmac=fe4f9c418f683f034f6af90d1dd5b86ac0355dd96332c59cc74598d0736107f6"));

        let http_ep = proj
            .endpoints
            .iter()
            .find(|e| e.kind == ProtocolKind::Http)
            .unwrap();
        let local_url = env::resolve_endpoint_url(http_ep, &proj, "local", &flat);
        let prod_url = env::resolve_endpoint_url(http_ep, &proj, "prod", &flat);
        assert!(local_url.starts_with("http://127.0.0.1:8080/anything/v1/orders"));
        assert!(prod_url.starts_with("https://api.example.com/anything/v1/orders"));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn schema_validation_and_contract_drift_detection() {
        let root = temp_dir("schema");
        workspace::seed_demo_project(&root).unwrap();
        let proj = workspace::load_project(&root, None).unwrap();

        let schema_str = &proj
            .schemas
            .iter()
            .find(|s| s.name == "CreateOrderReq")
            .unwrap()
            .schema_json;

        let bad_body = r#"{ "sku_id": "SKU_1", "quantity": "not_a_number" }"#;
        let diags = schema::validate_json_against_schema(bad_body, schema_str, &proj.schemas);
        assert!(diags.iter().any(|d| d.message.contains("expected `integer`")));

        // Drift detection: undeclared field + missing required field
        let expected_resp = r#"{
            "type": "object",
            "required": ["order_id", "pay_url"],
            "properties": {
                "order_id": { "type": "string", "description": "平台订单号" },
                "pay_url": { "type": "string", "description": "支付链接" }
            }
        }"#;
        let actual = serde_json::json!({
            "order_id": "ORD_99",
            "new_flag": true
        });
        let drifts = schema::detect_contract_drift(&actual, expected_resp, &proj.schemas);
        assert!(drifts.iter().any(|d| d.issue_type == "missing_required" && d.path == "$.pay_url"));
        assert!(drifts.iter().any(|d| d.issue_type == "undeclared_field" && d.path == "$.new_flag"));

        // Non-destructive merge preserves `description` while adding `new_flag`
        let merged = schema::merge_inferred_into_schema(expected_resp, &actual);
        assert_eq!(
            merged.pointer("/properties/order_id/description").and_then(serde_json::Value::as_str),
            Some("平台订单号")
        );
        assert_eq!(
            merged.pointer("/properties/new_flag/type").and_then(serde_json::Value::as_str),
            Some("boolean")
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn curl_parser_and_codegen() {
        let curl_sse = r#"curl -X POST https://api.openai.com/v1/chat/completions \
            -H "Authorization: Bearer sk-123" \
            -H "Content-Type: application/json" \
            -d '{"model":"gpt-4.1","stream":true,"messages":[{"role":"user","content":"hi"}]}'"#;
        let ep = interop::parse_curl(curl_sse).unwrap();
        assert_eq!(ep.kind, ProtocolKind::Aisse);
        assert_eq!(ep.auth.auth_type, "bearer");
        assert_eq!(ep.auth.token, "sk-123");

        let rust_code = interop::generate_code(&ep, &ProjectData::default(), "", "rust");
        assert!(rust_code.contains("reqwest::Client::new()"));
        assert!(rust_code.contains("https://api.openai.com/v1/chat/completions"));
    }

    #[tokio::test]
    async fn http_engine_loopback_timing_extract_assert_and_drift() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let io = TokioIo::new(stream);
            let _ = hyper::server::conn::http1::Builder::new()
                .serve_connection(
                    io,
                    service_fn(|_req| async {
                        let payload = serde_json::json!({
                            "order_id": "ORD_LOOPBACK_42",
                            "pay_url": "https://pay.test/42",
                            "extra_bonus": true
                        })
                        .to_string();
                        Ok::<_, std::convert::Infallible>(
                            Response::builder()
                                .status(StatusCode::OK)
                                .header("content-type", "application/json")
                                .body(Full::new(Bytes::from(payload)))
                                .unwrap(),
                        )
                    }),
                )
                .await;
        });

        let mut resp_schemas = BTreeMap::new();
        resp_schemas.insert(
            "200".to_owned(),
            serde_json::json!({
                "type": "object",
                "required": ["order_id", "pay_url"],
                "properties": {
                    "order_id": { "type": "string" },
                    "pay_url": { "type": "string" }
                }
            })
            .to_string(),
        );

        let ep = EndpointDoc {
            kind: ProtocolKind::Http,
            name: "Loopback Order".to_owned(),
            method: "POST".to_owned(),
            path: format!("http://{addr}/orders"),
            body_type: "json".to_owned(),
            body: r#"{"sku_id":"A1"}"#.to_owned(),
            response_schemas: resp_schemas,
            pipeline: crate::model::PipelineSpec {
                extract: vec![crate::model::ExtractRule {
                    var_name: "order_id".to_owned(),
                    source: "body.jsonpath".to_owned(),
                    expr: "$.order_id".to_owned(),
                }],
                assertions: vec![
                    crate::model::AssertionRule {
                        name: "status 200".to_owned(),
                        expr: "status == 200".to_owned(),
                        enabled: true,
                    },
                    crate::model::AssertionRule {
                        name: "id match".to_owned(),
                        expr: r#"$.order_id == "ORD_LOOPBACK_42""#.to_owned(),
                        enabled: true,
                    },
                ],
                ..Default::default()
            },
            ..EndpointDoc::default()
        };

        let res = engine::http::execute_http(ExecuteRequestOptions {
            endpoint: ep,
            ..Default::default()
        })
        .await
        .unwrap();

        assert_eq!(res.status_code, 200);
        assert!(res.timing.tcp_us > 0);
        assert!(res.timing.ttfb_us > 0);
        assert_eq!(
            res.extracted_vars.get("order_id").map(String::as_str),
            Some("ORD_LOOPBACK_42")
        );
        assert!(res.assertions.iter().all(|a| a.passed));
        assert!(res
            .contract_drift
            .iter()
            .any(|d| d.issue_type == "undeclared_field" && d.path == "$.extra_bonus"));
    }

    #[tokio::test]
    async fn ws_engine_loopback_echo_and_event_matching() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
            if let Some(Ok(msg)) = ws.next().await {
                if msg.is_text() {
                    let reply = r#"{"event":"order.status_changed","order_id":"ORD_1","status":"paid"}"#;
                    let _ = ws.send(tokio_tungstenite::tungstenite::Message::Text(reply.into())).await;
                }
            }
            let _ = ws.close(None).await;
        });

        let ep = EndpointDoc {
            kind: ProtocolKind::Ws,
            path: format!("ws://{addr}/stream"),
            headers: vec![KvParam::simple("X-Custom-Token", "abc")],
            ws_events: vec![crate::model::WsEventSpec {
                id: "paid".to_owned(),
                name: "OrderPaid".to_owned(),
                direction: "receive".to_owned(),
                match_expr: r#"$.event == "order.status_changed""#.to_owned(),
                ..Default::default()
            }],
            ..EndpointDoc::default()
        };

        let session = engine::ws::start_ws_session(ExecuteRequestOptions {
            endpoint: ep,
            ..Default::default()
        });

        // Wait until active then send
        let mut matched_seen = false;
        let mut sent = false;
        for _ in 0..20 {
            let Some(batch) = session.pull_next_batch().await else {
                break;
            };
            if batch.state == "active" && !sent {
                sent = true;
                session.send_text_native(r#"{"op":"subscribe"}"#.to_owned()).await.unwrap();
            }
            for f in &batch.frames {
                if f.matched_event == "OrderPaid" {
                    matched_seen = true;
                }
            }
            if matched_seen {
                break;
            }
        }
        session.close();
        assert!(matched_seen, "expected incoming WS frame matched to OrderPaid");
    }

    #[tokio::test]
    async fn aisse_engine_loopback_reasoning_content_tool_calls_and_mcp_injection() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let io = TokioIo::new(stream);
            let _ = hyper::server::conn::http1::Builder::new()
                .serve_connection(
                    io,
                    service_fn(|req: http::Request<hyper::body::Incoming>| async move {
                        let req_bytes = req.into_body().collect().await.unwrap().to_bytes();
                        let req_json: serde_json::Value =
                            serde_json::from_slice(&req_bytes).unwrap();
                        assert!(
                            req_json.get("tools").and_then(|t| t.as_array()).is_some_and(|a| !a.is_empty()),
                            "mounted MCP tools should be injected into outgoing LLM body"
                        );
                        let sse_body = concat!(
                            "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"Checking order...\"}}]}\n\n",
                            "data: {\"choices\":[{\"delta\":{\"content\":\"Order ORD_1 is **paid**.\"}}]}\n\n",
                            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_1\",\"function\":{\"name\":\"query_order_by_id\",\"arguments\":\"{\\\"order_id\\\":\\\"ORD_1\\\"}\"}}]}}]}\n\n",
                            "data: {\"usage\":{\"prompt_tokens\":12,\"completion_tokens\":18,\"total_tokens\":30}}\n\n",
                            "data: [DONE]\n\n"
                        );
                        Ok::<_, std::convert::Infallible>(
                            Response::builder()
                                .status(StatusCode::OK)
                                .header("content-type", "text/event-stream")
                                .body(Full::new(Bytes::from(sse_body)))
                                .unwrap(),
                        )
                    }),
                )
                .await;
        });

        let ep = EndpointDoc {
            kind: ProtocolKind::Aisse,
            method: "POST".to_owned(),
            path: format!("http://{addr}/v1/chat/completions"),
            ai_adapter: "openai-chat".to_owned(),
            body: r#"{"model":"test-model","stream":true,"messages":[{"role":"user","content":"status?"}]}"#.to_owned(),
            ..EndpointDoc::default()
        };

        let session = engine::aisse::start_aisse_session(ExecuteRequestOptions {
            endpoint: ep,
            injected_mcp_tools: vec![crate::model::McpToolSnapshot {
                name: "query_order_by_id".to_owned(),
                description: "Query order".to_owned(),
                input_schema_json: r#"{"type":"object","properties":{"order_id":{"type":"string"}}}"#.to_owned(),
            }],
            ..Default::default()
        });

        let mut latest_tel = None;
        while let Some(batch) = session.pull_next_batch().await {
            if let Some(tel) = batch.ai_telemetry {
                latest_tel = Some(tel);
            }
            if batch.state == "closed" || batch.state == "error" {
                break;
            }
        }
        let tel = latest_tel.expect("expected AI telemetry");
        assert!(tel.ttft_ms > 0);
        assert_eq!(tel.reasoning_text, "Checking order...");
        assert_eq!(tel.content_text, "Order ORD_1 is **paid**.");
        assert_eq!(tel.tool_calls.len(), 1);
        assert_eq!(tel.tool_calls[0].name, "query_order_by_id");
        assert_eq!(tel.total_tokens, 30);
    }

    #[tokio::test]
    async fn mcp_engine_loopback_streamable_http_handshake_and_tool_call() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        tokio::spawn(async move {
            for _ in 0..4 {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                let io = TokioIo::new(stream);
                tokio::spawn(async move {
                    let _ = hyper::server::conn::http1::Builder::new()
                        .serve_connection(
                            io,
                            service_fn(|req: http::Request<hyper::body::Incoming>| async move {
                                let bytes = req.into_body().collect().await.unwrap().to_bytes();
                                let v: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
                                let id = v.get("id").cloned().unwrap_or(serde_json::Value::Null);
                                let method = v.get("method").and_then(|m| m.as_str()).unwrap_or("");
                                let resp_json = match method {
                                    "initialize" => serde_json::json!({
                                        "jsonrpc": "2.0",
                                        "id": id,
                                        "result": {
                                            "protocolVersion": "2025-03-26",
                                            "serverInfo": { "name": "mock-mcp", "version": "0.1" },
                                            "capabilities": { "tools": {} }
                                        }
                                    }),
                                    "tools/list" => serde_json::json!({
                                        "jsonrpc": "2.0",
                                        "id": id,
                                        "result": {
                                            "tools": [{
                                                "name": "query_order_by_id",
                                                "description": "Lookup order",
                                                "inputSchema": {
                                                    "type": "object",
                                                    "properties": { "order_id": { "type": "string" } }
                                                }
                                            }]
                                        }
                                    }),
                                    "tools/call" => serde_json::json!({
                                        "jsonrpc": "2.0",
                                        "id": id,
                                        "result": {
                                            "content": [{ "type": "text", "text": "Order ORD_99: SHIPPED" }]
                                        }
                                    }),
                                    _ => serde_json::json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
                                };
                                Ok::<_, std::convert::Infallible>(
                                    Response::builder()
                                        .status(StatusCode::OK)
                                        .header("content-type", "application/json")
                                        .header("mcp-session-id", "sess_test_123")
                                        .body(Full::new(Bytes::from(resp_json.to_string())))
                                        .unwrap(),
                                )
                            }),
                        )
                        .await;
                });
            }
        });

        let ep = EndpointDoc {
            kind: ProtocolKind::Mcp,
            mcp_transport_type: "streamable_http".to_owned(),
            mcp_url: format!("http://{addr}/mcp"),
            ..EndpointDoc::default()
        };
        let session = engine::mcp::start_mcp_session(ExecuteRequestOptions {
            endpoint: ep,
            ..Default::default()
        });

        let mut discovered_tools = Vec::new();
        for _ in 0..10 {
            let Some(batch) = session.pull_next_batch().await else {
                break;
            };
            if !batch.mcp_tools.is_empty() {
                discovered_tools = batch.mcp_tools;
                break;
            }
        }
        assert_eq!(discovered_tools.len(), 1);
        assert_eq!(discovered_tools[0].name, "query_order_by_id");

        let tool_res = session
            .call_mcp_tool_native(
                "query_order_by_id".to_owned(),
                r#"{"order_id":"ORD_99"}"#.to_owned(),
            )
            .await
            .unwrap();
        assert!(tool_res.contains("SHIPPED"));
        session.close();
    }

    #[tokio::test]
    async fn grpc_engine_protox_unary_and_server_streaming_over_http2() {
        let root = temp_dir("grpc");
        workspace::seed_demo_project(&root).unwrap();

        let (pool, services) = engine::grpc::compile_proto_pool(
            &root,
            &["./protos".to_owned()],
            "order/v1/order.proto",
        )
        .unwrap();
        assert_eq!(services.len(), 1);
        assert_eq!(services[0].full_name, "order.v1.OrderService");
        assert_eq!(services[0].methods.len(), 2);

        let reply_desc = pool.get_message_by_name("order.v1.OrderReply").unwrap();
        let event_desc = pool.get_message_by_name("order.v1.OrderEvent").unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let reply_desc_srv = reply_desc.clone();
        let event_desc_srv = event_desc.clone();
        tokio::spawn(async move {
            for _ in 0..2 {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                let r_desc = reply_desc_srv.clone();
                let e_desc = event_desc_srv.clone();
                tokio::spawn(async move {
                    let io = TokioIo::new(stream);
                    let _ = hyper::server::conn::http2::Builder::new(TokioExecutor::new())
                        .serve_connection(
                            io,
                            service_fn(move |req: http::Request<hyper::body::Incoming>| {
                                let r_desc = r_desc.clone();
                                let e_desc = e_desc.clone();
                                async move {
                                    let path = req.uri().path().to_owned();
                                    let _ = req.into_body().collect().await;
                                    if path.ends_with("/GetOrder") {
                                        let pb = engine::grpc::encode_json_to_proto(
                                            &r_desc,
                                            r#"{"order_id":"ORD_77","status":"paid","amount_cents":19800}"#,
                                        )
                                        .unwrap();
                                        let frame = engine::grpc::wrap_grpc_frame(&pb);
                                        Ok::<_, std::convert::Infallible>(
                                            Response::builder()
                                                .status(StatusCode::OK)
                                                .header("content-type", "application/grpc+proto")
                                                .header("grpc-status", "0")
                                                .body(Full::new(frame))
                                                .unwrap(),
                                        )
                                    } else {
                                        let pb1 = engine::grpc::encode_json_to_proto(
                                            &e_desc,
                                            r#"{"order_id":"ORD_77","status":"paid","detail":"Paid ok"}"#,
                                        )
                                        .unwrap();
                                        let pb2 = engine::grpc::encode_json_to_proto(
                                            &e_desc,
                                            r#"{"order_id":"ORD_77","status":"shipped","detail":"SF Express"}"#,
                                        )
                                        .unwrap();
                                        let mut combined = Vec::new();
                                        combined.extend_from_slice(&engine::grpc::wrap_grpc_frame(&pb1));
                                        combined.extend_from_slice(&engine::grpc::wrap_grpc_frame(&pb2));
                                        Ok::<_, std::convert::Infallible>(
                                            Response::builder()
                                                .status(StatusCode::OK)
                                                .header("content-type", "application/grpc+proto")
                                                .header("grpc-status", "0")
                                                .body(Full::new(Bytes::from(combined)))
                                                .unwrap(),
                                        )
                                    }
                                }
                            }),
                        )
                        .await;
                });
            }
        });

        // 1. Unary gRPC test
        let unary_ep = EndpointDoc {
            kind: ProtocolKind::Grpc,
            path: format!("http://{addr}"),
            grpc_schema_mode: "proto_file".to_owned(),
            grpc_proto_file: "order/v1/order.proto".to_owned(),
            grpc_service: "order.v1.OrderService".to_owned(),
            grpc_method: "GetOrder".to_owned(),
            grpc_call_type: "unary".to_owned(),
            body: r#"{"order_id":"ORD_77"}"#.to_owned(),
            ..EndpointDoc::default()
        };
        let ures = engine::grpc::execute_grpc_unary(ExecuteRequestOptions {
            project_root: root.to_string_lossy().into_owned(),
            endpoint: unary_ep,
            ..Default::default()
        })
        .await
        .unwrap();
        assert_eq!(ures.status_code, 0);
        assert!(ures.body.contains("ORD_77"));
        assert!(ures.body.contains("19800"));

        // 2. Server Streaming gRPC test
        let stream_ep = EndpointDoc {
            kind: ProtocolKind::Grpc,
            path: format!("http://{addr}"),
            grpc_schema_mode: "proto_file".to_owned(),
            grpc_proto_file: "order/v1/order.proto".to_owned(),
            grpc_service: "order.v1.OrderService".to_owned(),
            grpc_method: "WatchOrder".to_owned(),
            grpc_call_type: "server_streaming".to_owned(),
            body: r#"{"order_id":"ORD_77","include_history":true}"#.to_owned(),
            ..EndpointDoc::default()
        };
        let session = engine::grpc::start_grpc_session(ExecuteRequestOptions {
            project_root: root.to_string_lossy().into_owned(),
            endpoint: stream_ep,
            ..Default::default()
        });
        let mut incoming_msgs = Vec::new();
        while let Some(batch) = session.pull_next_batch().await {
            for f in batch.frames {
                if f.direction == "incoming" && f.channel == "grpc.msg" {
                    incoming_msgs.push(f.payload);
                }
            }
            if batch.state == "closed" || batch.state == "error" {
                break;
            }
        }
        assert_eq!(incoming_msgs.len(), 2);
        assert!(incoming_msgs[0].contains("paid"));
        assert!(incoming_msgs[1].contains("shipped"));

        let _ = std::fs::remove_dir_all(&root);
    }
}
