//! Wiredeck native Rust core (`nshm`):
//! YAML workspace & multi-service environment storage, SQLite 3-layer draft/history DB,
//! `$ref` JSON Schema validation & Contract Drift detection, cURL/OpenAPI/MCP interop,
//! and native execution engines for HTTP, WebSocket, AI SSE, MCP, and gRPC.

mod apifox;
mod apifox_token;
pub mod engine;
pub mod env;
pub mod i18n;
pub mod interop;
pub mod model;
pub mod pipeline;
pub mod runner;
pub mod schema;
pub mod storage;
pub mod workspace;

use std::{collections::BTreeMap, path::Path};

use nsh_core::prelude::*;

use crate::{
    apifox_token::ApifoxSession,
    engine::session::StreamSession,
    model::{
        CollectionRunOptions, CollectionRunReport, EndpointDoc, EnvironmentDoc,
        ExecuteRequestOptions, FolderDoc, GlobalSettings, GrpcServiceInfo, HistoryEntry,
        HistoryReplayData, ImportCommitRequest, ImportHistoryEntry, ImportPreviewReport, KvParam,
        ProjectData, ProjectSettingsDoc, ProtocolKind, RecentProject, SavedCase, SchemaDiagnostic,
        SchemaDoc, SpecDiffPreview, UnaryResult,
    },
};

static FOLDER_PICKER_FAKE_ACTIVE: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);
static FOLDER_PICKER_FAKE_QUEUE: std::sync::Mutex<std::collections::VecDeque<Option<String>>> =
    std::sync::Mutex::new(std::collections::VecDeque::new());

struct FolderPickerFake;

impl nsh_core::fake::Fake for FolderPickerFake {
    fn install(&self) {
        FOLDER_PICKER_FAKE_ACTIVE.store(true, std::sync::atomic::Ordering::SeqCst);
        if let Ok(mut q) = FOLDER_PICKER_FAKE_QUEUE.lock() {
            q.clear();
        }
    }

    fn call(&self, method: &str, args: &[nsh_core::JsonValue]) -> Result<nsh_core::JsonValue, String> {
        match method {
            "setNextFolder" | "push" => {
                let next = args.first().and_then(|v| v.as_str()).map(ToOwned::to_owned);
                FOLDER_PICKER_FAKE_QUEUE
                    .lock()
                    .map_err(|e| e.to_string())?
                    .push_back(next);
                Ok(nsh_core::JsonValue::Null)
            }
            "clear" => {
                FOLDER_PICKER_FAKE_QUEUE
                    .lock()
                    .map_err(|e| e.to_string())?
                    .clear();
                Ok(nsh_core::JsonValue::Null)
            }
            _ => Err(format!("Unknown folder-picker fake method: {method}")),
        }
    }
}

struct TestSupportFake;

impl nsh_core::fake::Fake for TestSupportFake {
    fn install(&self) {}

    fn call(&self, method: &str, args: &[nsh_core::JsonValue]) -> Result<nsh_core::JsonValue, String> {
        match method {
            "startEchoHttpServer" => {
                let std_listener =
                    std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
                std_listener
                    .set_nonblocking(true)
                    .map_err(|e| e.to_string())?;
                let port = std_listener.local_addr().map_err(|e| e.to_string())?.port();
                engine::runtime_handle().spawn(async move {
                    use tokio::io::{AsyncReadExt, AsyncWriteExt};
                    let Ok(listener) = tokio::net::TcpListener::from_std(std_listener) else {
                        return;
                    };
                    loop {
                        let Ok((mut sock, _)) = listener.accept().await else {
                            break;
                        };
                        tokio::spawn(async move {
                            let mut buf = Vec::with_capacity(4096);
                            let mut tmp = [0u8; 4096];
                            let mut header_end = None;
                            let mut content_len = 0usize;
                            while buf.len() < 262_144 {
                                let Ok(n) = sock.read(&mut tmp).await else {
                                    break;
                                };
                                if n == 0 {
                                    break;
                                }
                                buf.extend_from_slice(&tmp[..n]);
                                if header_end.is_none() {
                                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                                        let end = pos + 4;
                                        header_end = Some(end);
                                        let hdr_str = String::from_utf8_lossy(&buf[..pos]);
                                        for line in hdr_str.lines().skip(1) {
                                            if let Some((k, v)) = line.split_once(':') {
                                                if k.trim().eq_ignore_ascii_case("content-length") {
                                                    content_len = v.trim().parse().unwrap_or(0);
                                                }
                                            }
                                        }
                                    }
                                }
                                if let Some(end) = header_end {
                                    if buf.len() >= end + content_len {
                                        break;
                                    }
                                }
                            }
                            let end = header_end.unwrap_or(buf.len());
                            let head_str = String::from_utf8_lossy(&buf[..end]);
                            let first_line = head_str.lines().next().unwrap_or("");
                            let target = first_line.split_whitespace().nth(1).unwrap_or("/");
                            let body_bytes = if end < buf.len() {
                                &buf[end..buf.len().min(end + content_len)]
                            } else {
                                &[]
                            };
                            let echo_body = String::from_utf8_lossy(body_bytes).into_owned();
                            let resp_json = serde_json::json!({
                                "ok": true,
                                "echoUrl": target,
                                "echoBody": echo_body,
                            })
                            .to_string();
                            let resp = format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nX-Echo-Server: wiredeck-test\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                                resp_json.len(),
                                resp_json
                            );
                            let _ = sock.write_all(resp.as_bytes()).await;
                            let _ = sock.shutdown().await;
                        });
                    }
                });
                Ok(nsh_core::JsonValue::String(format!("http://127.0.0.1:{port}")))
            }
            "startGrpcReflectionServer" => {
                use bytes::Bytes;
                use http::{Response, StatusCode};
                use http_body_util::{BodyExt, Full};
                use hyper::service::service_fn;
                use hyper_util::rt::{TokioExecutor, TokioIo};
                use prost::Message;
                use prost_types::FileDescriptorSet;

                let proto_src = r#"
                    syntax = "proto3";
                    package order.v1;
                    service OrderService {
                        rpc GetOrder(.order.v1.OrderRequest) returns (.order.v1.OrderReply);
                        rpc WatchOrder(.order.v1.OrderRequest) returns (stream .order.v1.OrderEvent);
                    }
                    message OrderRequest {
                        string order_id = 1;
                    }
                    message OrderReply {
                        string order_id = 1;
                        string status = 2;
                    }
                    message OrderEvent {
                        string order_id = 1;
                        string status = 2;
                    }
                "#;
                let file = protox::file::File::from_source("order/v1/order.proto", proto_src)
                    .map_err(|e| e.to_string())?;
                let fds = FileDescriptorSet {
                    file: vec![file.file_descriptor_proto().clone()],
                };
                let fds_bytes = fds.encode_to_vec();
                let pool = prost_reflect::DescriptorPool::from_file_descriptor_set(fds)
                    .map_err(|e| e.to_string())?;
                let req_desc = pool
                    .get_message_by_name("order.v1.OrderRequest")
                    .ok_or_else(|| "missing OrderRequest".to_owned())?;
                let reply_desc = pool
                    .get_message_by_name("order.v1.OrderReply")
                    .ok_or_else(|| "missing OrderReply".to_owned())?;

                let std_listener =
                    std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
                std_listener
                    .set_nonblocking(true)
                    .map_err(|e| e.to_string())?;
                let port = std_listener.local_addr().map_err(|e| e.to_string())?.port();

                engine::runtime_handle().spawn(async move {
                    let Ok(listener) = tokio::net::TcpListener::from_std(std_listener) else {
                        return;
                    };
                    loop {
                        let Ok((stream, _)) = listener.accept().await else {
                            break;
                        };
                        let fds_bytes = fds_bytes.clone();
                        let req_desc = req_desc.clone();
                        let reply_desc = reply_desc.clone();
                        tokio::spawn(async move {
                            let io = TokioIo::new(stream);
                            let _ = hyper::server::conn::http2::Builder::new(TokioExecutor::new())
                                .serve_connection(
                                    io,
                                    service_fn(move |req: http::Request<hyper::body::Incoming>| {
                                        let fds_bytes = fds_bytes.clone();
                                        let req_desc = req_desc.clone();
                                        let reply_desc = reply_desc.clone();
                                        async move {
                                            let path = req.uri().path().to_owned();
                                            let body = req
                                                .into_body()
                                                .collect()
                                                .await
                                                .map(|c| c.to_bytes())
                                                .unwrap_or_default();
                                            if path.ends_with("/ServerReflectionInfo") {
                                                fn field(number: u8, data: &[u8]) -> Vec<u8> {
                                                    let mut out = vec![(number << 3) | 2];
                                                    prost::encoding::encode_varint(
                                                        data.len() as u64,
                                                        &mut out,
                                                    );
                                                    out.extend_from_slice(data);
                                                    out
                                                }
                                                let frames =
                                                    engine::grpc::unwrap_grpc_frames(&body);
                                                let mut responses = Vec::new();
                                                for request in frames {
                                                    let response =
                                                        match request.first().map(|b| b >> 3) {
                                                            Some(7) => field(
                                                                6,
                                                                &field(
                                                                    1,
                                                                    &field(
                                                                        1,
                                                                        b"order.v1.OrderService",
                                                                    ),
                                                                ),
                                                            ),
                                                            Some(4) | Some(3) => {
                                                                field(4, &fds_bytes)
                                                            }
                                                            _ => field(7, &[8, 5]),
                                                        };
                                                    responses.extend_from_slice(
                                                        &engine::grpc::wrap_grpc_frame(&response),
                                                    );
                                                }
                                                return Ok::<_, std::convert::Infallible>(
                                                    Response::builder()
                                                        .status(StatusCode::OK)
                                                        .header(
                                                            "content-type",
                                                            "application/grpc+proto",
                                                        )
                                                        .header("grpc-status", "0")
                                                        .body(Full::new(Bytes::from(responses)))
                                                        .unwrap(),
                                                );
                                            }
                                            let frames = engine::grpc::unwrap_grpc_frames(&body);
                                            let order_id = frames
                                                .first()
                                                .and_then(|f| {
                                                    engine::grpc::decode_proto_to_json(
                                                        &req_desc, f,
                                                    )
                                                    .ok()
                                                })
                                                .and_then(|s| {
                                                    serde_json::from_str::<serde_json::Value>(&s)
                                                        .ok()
                                                })
                                                .and_then(|v| {
                                                    v.get("orderId")
                                                        .or_else(|| v.get("order_id"))
                                                        .and_then(|x| x.as_str())
                                                        .map(str::to_owned)
                                                })
                                                .unwrap_or_else(|| "ORD_DEFAULT".to_owned());
                                            let reply_json = serde_json::json!({
                                                "order_id": order_id,
                                                "status": "REFLECTED_OK"
                                            })
                                            .to_string();
                                            let pb = engine::grpc::encode_json_to_proto(
                                                &reply_desc,
                                                &reply_json,
                                            )
                                            .unwrap_or_default();
                                            let frame = engine::grpc::wrap_grpc_frame(&pb);
                                            Ok::<_, std::convert::Infallible>(
                                                Response::builder()
                                                    .status(StatusCode::OK)
                                                    .header(
                                                        "content-type",
                                                        "application/grpc+proto",
                                                    )
                                                    .header("grpc-status", "0")
                                                    .body(Full::new(frame))
                                                    .unwrap(),
                                            )
                                        }
                                    }),
                                )
                                .await;
                        });
                    }
                });
                Ok(nsh_core::JsonValue::String(format!("127.0.0.1:{port}")))
            }
            "seedHistory" => {
                let raw = args
                    .first()
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| "seedHistory expects a JSON string".to_owned())?;
                let entry: HistoryEntry =
                    serde_json::from_str(raw).map_err(|e| format!("invalid HistoryEntry: {e}"))?;
                storage::with_storage(|db| db.record_history(&entry))?;
                Ok(nsh_core::JsonValue::Null)
            }
            _ => Err(format!("Unknown test-support fake method: {method}")),
        }
    }
}

/// Native module entry point imported as `wiredeck-native` in TSX.
#[native_module("wiredeck-native")]
fn native(registry: &mut Registry) {
    registry
        .module::<WorkspaceApi>()
        .module::<EngineApi>()
        .module::<InteropApi>()
        .class::<StreamSession>()
        .class::<ApifoxSession>()
        .fake("wiredeck-native/apifox", std::sync::Arc::new(apifox_token::ApifoxFake))
        .fake("wiredeck-native/folder-picker", std::sync::Arc::new(FolderPickerFake))
        .fake("wiredeck-native/test-support", std::sync::Arc::new(TestSupportFake));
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
            let resolved = workspace::expand_tilde(&root_path);
            workspace::load_project(&resolved, env_id.as_deref())
        }))
    }

    /// Lists recently opened projects from SQLite.
    pub fn list_recent_projects() -> Result<Vec<RecentProject>, JsError> {
        storage::with_storage(|db| db.list_recent_projects()).map_err(JsError::Error)
    }

    /// Creates and loads a new YAML project at `root_path`.
    pub fn create_project(root_path: String, name: String) -> Result<Later<ProjectData>, JsError> {
        Ok(spawn_io(async move {
            let resolved = workspace::expand_tilde(&root_path);
            workspace::create_new_project(&resolved, &name)
        }))
    }

    /// Opens the native OS directory chooser (`NSOpenPanel` on macOS with new-folder support,
    /// `IFileOpenDialog` on Windows, `GtkFileDialog` on Linux) and returns the selected absolute
    /// folder path, or `null` when the user cancels.
    pub fn pick_folder(
        title: Option<String>,
        button_label: Option<String>,
        initial_dir: Option<String>,
    ) -> Result<Later<Option<String>>, JsError> {
        if FOLDER_PICKER_FAKE_ACTIVE.load(std::sync::atomic::Ordering::SeqCst) {
            let picked = FOLDER_PICKER_FAKE_QUEUE
                .lock()
                .map_err(|e| JsError::Error(e.to_string()))?
                .pop_front()
                .flatten();
            return Ok(Later::new(async move { Ok::<_, JsError>(picked) }));
        }
        let mut dialog = nsh_core::file_dialog::OpenDialog::folders();
        if let Some(t) = title.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty()) {
            dialog = dialog.title(t);
        }
        if let Some(lbl) = button_label
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
        {
            dialog = dialog.button_label(lbl);
        }
        if let Some(dir) = initial_dir
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
        {
            let expanded = workspace::expand_tilde(&dir);
            if expanded.is_dir() {
                dialog = dialog.directory(expanded);
            } else if let Some(parent) = expanded.parent().filter(|p| p.is_dir()) {
                dialog = dialog.directory(parent.to_path_buf());
            }
        }
        Ok(Later::new(async move {
            match nsh_core::prelude::pick_paths(dialog).await {
                Ok(Some(paths)) => Ok(paths.into_iter().next().map(|p| p.display().to_string())),
                Ok(None) => Ok(None),
                Err(err) => Err(JsError::Error(err)),
            }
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
        active_env_id: Option<String>,
    ) -> Result<Later<ProjectData>, JsError> {
        Ok(spawn_io(async move {
            let p = Path::new(&root_path);
            let target_env = active_env_id
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| env_doc.id.clone());
            workspace::save_environment(p, &env_doc)?;
            workspace::load_project(p, Some(&target_env))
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
            .map_err(JsError::Error)?;
        workspace::clear_all_project_caches();
        Ok(())
    }

    /// Deletes a runtime variable (or clears all when `key` is empty).
    pub fn delete_runtime_var(
        project_id: String,
        env_name: String,
        key: String,
    ) -> Result<(), JsError> {
        storage::with_storage(|db| db.delete_runtime_var(&project_id, &env_name, &key))
            .map_err(JsError::Error)?;
        workspace::clear_all_project_caches();
        Ok(())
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

    /// Applies a validated selection in one pass and reloads the project once.
    pub fn batch_edit_endpoints(
        root_path: String,
        paths: Vec<String>,
        action: String,
        value: String,
        env_id: String,
    ) -> Result<Later<ProjectData>, JsError> {
        Ok(spawn_io(async move {
            workspace::batch_edit_endpoints(Path::new(&root_path), &paths, &action, &value, &env_id)
        }))
    }

    /// Saves editable project settings (`project.yaml`) and reloads project.
    pub fn save_project_settings(
        root_path: String,
        settings: ProjectSettingsDoc,
        env_id: String,
    ) -> Result<Later<ProjectData>, JsError> {
        Ok(spawn_io(async move {
            let p = Path::new(&root_path);
            workspace::save_project_settings(p, &settings)?;
            workspace::load_project(p, Some(&env_id))
        }))
    }

    /// Saves a folder metadata document (`<rel_path>/_folder.yaml`) and reloads project.
    pub fn save_folder(
        root_path: String,
        folder: FolderDoc,
        env_id: String,
    ) -> Result<Later<ProjectData>, JsError> {
        Ok(spawn_io(async move {
            let p = Path::new(&root_path);
            workspace::save_folder_doc(p, &folder)?;
            workspace::load_project(p, Some(&env_id))
        }))
    }

    /// Creates a new root or nested folder under `collections/` and reloads project.
    pub fn create_folder(
        root_path: String,
        parent_folder: String,
        name: String,
        slug: String,
        env_id: String,
    ) -> Result<Later<ProjectData>, JsError> {
        Ok(spawn_io(async move {
            let p = Path::new(&root_path);
            workspace::create_folder(p, &parent_folder, &name, &slug)?;
            workspace::load_project(p, Some(&env_id))
        }))
    }

    /// Deletes a folder directory tree under `collections/` and reloads project.
    pub fn delete_folder(
        root_path: String,
        folder_rel_path: String,
        env_id: String,
    ) -> Result<Later<ProjectData>, JsError> {
        Ok(spawn_io(async move {
            let p = Path::new(&root_path);
            workspace::delete_folders(p, &[folder_rel_path], &env_id)
        }))
    }

    /// Removes the selected collection subtrees as a single checked operation.
    pub fn delete_folders(
        root_path: String,
        paths: Vec<String>,
        env_id: String,
    ) -> Result<Later<ProjectData>, JsError> {
        Ok(spawn_io(async move {
            workspace::delete_folders(Path::new(&root_path), &paths, &env_id)
        }))
    }

    /// Renders a live `project.yaml` preview string from editable settings.
    pub fn preview_project_yaml(settings: ProjectSettingsDoc) -> Result<String, JsError> {
        workspace::project_settings_to_yaml_string(&settings).map_err(JsError::Error)
    }

    /// Renders a live `_folder.yaml` preview string from editable folder settings.
    pub fn preview_folder_yaml(folder: FolderDoc) -> Result<String, JsError> {
        workspace::folder_doc_to_yaml_string(&folder).map_err(JsError::Error)
    }

    /// Computes the live resolved base URL for a folder (`service_base` + stacked `path_prefix`).
    pub fn preview_folder_url(
        root_path: String,
        env_id: String,
        folder: FolderDoc,
    ) -> Result<String, JsError> {
        let project = if root_path.is_empty() {
            std::sync::Arc::new(ProjectData::default())
        } else {
            workspace::get_cached_or_load_project(Path::new(&root_path), Some(&env_id))
                .unwrap_or_else(|_| std::sync::Arc::new(ProjectData::default()))
        };
        let (vars, _) = env::resolve_variables(&project, &env_id, &BTreeMap::new());
        Ok(env::resolve_folder_base_url(&folder, &project, &env_id, &vars))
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
        let project = if root_path.is_empty() {
            std::sync::Arc::new(ProjectData::default())
        } else {
            workspace::get_cached_or_load_project(Path::new(&root_path), None)
                .unwrap_or_else(|_| std::sync::Arc::new(ProjectData::default()))
        };
        Ok(schema::validate_json_against_schema(
            &json_text,
            &schema_json,
            &project.schemas,
        ))
    }

    /// Extracts field descriptors from a JSON Schema for `<Editor>` autocomplete.
    pub fn extract_schema_fields(
        root_path: String,
        schema_json: String,
    ) -> Result<Vec<KvParam>, JsError> {
        let project = if root_path.is_empty() {
            std::sync::Arc::new(ProjectData::default())
        } else {
            workspace::get_cached_or_load_project(Path::new(&root_path), None)
                .unwrap_or_else(|_| std::sync::Arc::new(ProjectData::default()))
        };
        Ok(schema::extract_schema_fields(&schema_json, &project.schemas))
    }

    /// Computes the live resolved URL preview (with active multi-service base URL & variables).
    pub fn preview_url(
        root_path: String,
        env_id: String,
        endpoint: EndpointDoc,
    ) -> Result<String, JsError> {
        let project = if root_path.is_empty() {
            std::sync::Arc::new(ProjectData::default())
        } else {
            workspace::get_cached_or_load_project(Path::new(&root_path), Some(&env_id))
                .unwrap_or_else(|_| std::sync::Arc::new(ProjectData::default()))
        };
        let (vars, _) = env::resolve_variables(&project, &env_id, &BTreeMap::new());
        Ok(env::resolve_endpoint_url(&endpoint, &project, &env_id, &vars))
    }

    /// Lists execution history records from SQLite.
    pub fn list_history(project_id: String, limit: u32) -> Result<Vec<HistoryEntry>, JsError> {
        storage::with_storage(|db| db.list_history(&project_id, limit)).map_err(JsError::Error)
    }

    /// Reconstructs full request parameters and response state for replaying a `HistoryEntry`.
    pub fn reconstruct_history_replay(
        root_path: String,
        env_id: String,
        entry: HistoryEntry,
    ) -> Result<HistoryReplayData, JsError> {
        let project = if root_path.is_empty() {
            std::sync::Arc::new(ProjectData::default())
        } else {
            workspace::get_cached_or_load_project(Path::new(&root_path), Some(&env_id))
                .unwrap_or_else(|_| std::sync::Arc::new(ProjectData::default()))
        };
        Ok(engine::http::reconstruct_history_replay(
            &project, &env_id, &entry,
        ))
    }

    /// Clears execution history in SQLite.
    pub fn clear_history(project_id: String) -> Result<(), JsError> {
        storage::with_storage(|db| db.clear_history(&project_id)).map_err(JsError::Error)
    }

    /// Computes a lightweight disk fingerprint (`count:bytes:max_mtime_ns`) for Git/external reload detection.
    pub fn get_project_fingerprint(root_path: String) -> Result<String, JsError> {
        workspace::compute_project_fingerprint(Path::new(&root_path)).map_err(JsError::Error)
    }

    /// Promotes a temporary Scratchpad request into a Git-tracked YAML file in the project.
    pub fn archive_scratchpad(
        root_path: String,
        folder_path: String,
        slug: String,
        endpoint: EndpointDoc,
        env_id: String,
    ) -> Result<Later<ProjectData>, JsError> {
        Ok(spawn_io(async move {
            let p = Path::new(&root_path);
            workspace::archive_scratchpad_endpoint(p, &folder_path, &slug, endpoint)?;
            workspace::load_project(p, Some(&env_id))
        }))
    }

    /// Loads persisted global application settings (proxy, i18n, theme, request defaults, certs, shortcuts).
    pub fn get_global_settings() -> Result<GlobalSettings, JsError> {
        let settings =
            storage::with_storage(|db| db.get_global_settings()).map_err(JsError::Error)?;
        crate::i18n::set_language(&settings.language);
        Ok(settings)
    }

    /// Saves global application settings to SQLite and returns the normalized copy.
    pub fn save_global_settings(settings: GlobalSettings) -> Result<GlobalSettings, JsError> {
        let saved = storage::with_storage(|db| db.save_global_settings(&settings))
            .map_err(JsError::Error)?;
        crate::i18n::set_language(&saved.language);
        Ok(saved)
    }

    /// Validates an X.509 PEM certificate (and optional private key PEM), returning parsed cert count.
    pub fn validate_certificate_pem(
        cert_pem: String,
        key_pem: Option<String>,
    ) -> Result<u32, JsError> {
        engine::transport::validate_pem_bundle(&cert_pem, key_pem.as_deref())
            .map_err(JsError::Error)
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

    /// List import paths using the same include roots as protox.
    pub fn list_grpc_proto_files(
        root_path: String,
        proto_dirs: Vec<String>,
    ) -> Result<Later<Vec<String>>, JsError> {
        Ok(spawn_io(async move {
            let files = engine::grpc::project_proto_files(Path::new(&root_path), &proto_dirs);
            Ok(files.into_iter().map(|p| p.to_string_lossy().replace('\\', "/")).collect())
        }))
    }

    /// Pick a top-level proto by path so sibling imports remain resolvable.
    pub fn pick_grpc_proto_file(root_path: String) -> Result<Later<Option<String>>, JsError> {
        use nsh_core::file_dialog::{FileFilter, OpenDialog};
        let mut dialog = OpenDialog::files().filter(FileFilter::new("Protobuf", ["proto"]));
        if !root_path.is_empty() {
            dialog = dialog.directory(std::path::PathBuf::from(root_path));
        }
        Ok(Later::new(async move {
            let paths = nsh_core::prelude::pick_paths(dialog).await.map_err(JsError::Error)?;
            Ok::<_, JsError>(paths.and_then(|paths| paths.into_iter().next()).map(|p| p.display().to_string()))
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
                std::sync::Arc::new(ProjectData::default())
            } else {
                workspace::get_cached_or_load_project(Path::new(&root_path), Some(&env_id))?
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
            runner::execute_collection_run(CollectionRunOptions {
                root_path,
                env_id,
                folder_filter,
                concurrency: 1,
                dataset_text: String::new(),
                run_saved_cases: false,
            })
            .await
        }))
    }

    /// Advanced Collection Runner: folder filter, Saved Cases, concurrency, CSV/JSON dataset & P50/P95/P99.
    pub fn run_collection_advanced(
        options: CollectionRunOptions,
    ) -> Result<Later<CollectionRunReport>, JsError> {
        Ok(spawn_io(async move {
            runner::execute_collection_run(options).await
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

    /// Fetches a remote OpenAPI/Postman/Apifox/MCP/cURL text document over HTTP/HTTPS
    /// honoring Global Proxy, custom CA/mTLS certificates, and redirects.
    pub fn fetch_remote_text(
        url: String,
        headers: Option<Vec<KvParam>>,
        insecure_tls: Option<bool>,
    ) -> Result<Later<String>, JsError> {
        Ok(spawn_io(async move {
            let hdrs = headers.unwrap_or_default();
            engine::http::fetch_remote_text(&url, &hdrs, insecure_tls.unwrap_or(false)).await
        }))
    }

    /// Parses and imports a cURL command directly into `target_folder` (defaults to `collections`).
    pub fn import_curl(
        root_path: String,
        raw_curl: String,
        target_folder: String,
    ) -> Result<Later<String>, JsError> {
        Ok(spawn_io(async move {
            let p = Path::new(&root_path);
            let res = interop::import_curl_to_folder(p, &raw_curl, &target_folder);
            workspace::invalidate_project_cache(p);
            res
        }))
    }

    /// Imports Claude Desktop / Cursor `mcpServers` JSON into `target_folder` (defaults to `mcp`).
    pub fn import_mcp_servers(
        root_path: String,
        raw_json: String,
        target_folder: Option<String>,
    ) -> Result<Later<Vec<String>>, JsError> {
        Ok(spawn_io(async move {
            let p = Path::new(&root_path);
            let folder = target_folder.as_deref().unwrap_or("mcp");
            let res = interop::import_mcp_servers_to_folder(p, &raw_json, folder);
            workspace::invalidate_project_cache(p);
            res
        }))
    }

    /// Imports Swagger 2.0 / OpenAPI 3.0/3.1 JSON or YAML non-destructively into `target_folder` (defaults to `collections`).
    pub fn import_openapi(
        root_path: String,
        spec_text: String,
        target_folder: Option<String>,
    ) -> Result<Later<Vec<String>>, JsError> {
        Ok(spawn_io(async move {
            let p = Path::new(&root_path);
            let folder = target_folder.as_deref().unwrap_or("collections");
            let res = interop::import_openapi_to_folder(p, &spec_text, folder);
            workspace::invalidate_project_cache(p);
            res
        }))
    }

    /// Dry-runs an import (`curl`, `openapi`, `postman`, `mcp`) against an ephemeral snapshot
    /// and returns Before/After YAML diffs without modifying the project directory on disk.
    pub fn preview_import(
        root_path: String,
        format: String,
        raw_payload: String,
        target_folder: String,
    ) -> Result<Later<ImportPreviewReport>, JsError> {
        Ok(spawn_io(async move {
            let resolved = workspace::expand_tilde(&root_path);
            interop::preview_import(&resolved, &format, &raw_payload, &target_folder)
        }))
    }

    /// Commits selected files from a previewed import to disk and records an import history entry in SQLite.
    pub fn commit_import_preview(
        request: ImportCommitRequest,
    ) -> Result<Later<Vec<String>>, JsError> {
        Ok(spawn_io(async move { interop::commit_import_preview(request) }))
    }

    /// Lists saved import history metadata for a project (newest first).
    pub fn list_import_history(
        project_id: String,
        limit: Option<u32>,
    ) -> Result<Vec<ImportHistoryEntry>, JsError> {
        storage::with_storage(|db| db.list_import_history(&project_id, limit.unwrap_or(50)))
            .map_err(JsError::Error)
    }

    /// Loads the stored raw payload snapshot for a specific import history record.
    pub fn get_import_history_payload(history_id: String) -> Result<String, JsError> {
        storage::with_storage(|db| db.get_import_history_payload(&history_id))
            .map_err(JsError::Error)
    }

    /// Deletes a single import history record from SQLite.
    pub fn delete_import_history_item(history_id: String) -> Result<(), JsError> {
        storage::with_storage(|db| db.delete_import_history_item(&history_id))
            .map_err(JsError::Error)
    }

    /// Clears all import history records for a project.
    pub fn clear_import_history(project_id: String) -> Result<(), JsError> {
        storage::with_storage(|db| db.clear_import_history(&project_id)).map_err(JsError::Error)
    }

    /// Generates runnable client code (`curl`, `rust`, `typescript`, `python`, `go`, `grpcurl`).
    pub fn generate_code(
        root_path: String,
        env_id: String,
        endpoint: EndpointDoc,
        lang: String,
    ) -> Result<String, JsError> {
        let project = if root_path.is_empty() {
            std::sync::Arc::new(ProjectData::default())
        } else {
            workspace::get_cached_or_load_project(Path::new(&root_path), Some(&env_id))
                .unwrap_or_else(|_| std::sync::Arc::new(ProjectData::default()))
        };
        Ok(interop::generate_code(&endpoint, &project, &env_id, &lang))
    }

    /// Exports the full project specification as a Markdown document.
    pub fn export_markdown(root_path: String) -> Result<String, JsError> {
        let project = workspace::get_cached_or_load_project(Path::new(&root_path), None)
            .map_err(JsError::Error)?;
        Ok(interop::export_markdown_doc(&project))
    }

    /// Imports Postman Collection v2.1, Postman Environment, or Apifox Export JSON into `target_folder`.
    pub fn import_postman_or_apifox(
        root_path: String,
        raw_json: String,
        target_folder: Option<String>,
    ) -> Result<Later<Vec<String>>, JsError> {
        Ok(spawn_io(async move {
            let p = Path::new(&root_path);
            let folder = target_folder.as_deref().unwrap_or("collections");
            let res = interop::import_postman_or_apifox_to_folder(p, &raw_json, folder);
            workspace::invalidate_project_cache(p);
            res
        }))
    }

    /// Create a temporary Apifox session without changing the stored token.
    pub fn apifox_session(token: String) -> Result<ApifoxSession, JsError> {
        ApifoxSession::new(&token).map_err(JsError::Error)
    }

    /// Open the system credential as a session without returning the secret.
    pub fn saved_apifox_session() -> Result<Later<Option<Instance<ApifoxSession>>>, JsError> {
        Ok(Later::new(async {
            ApifoxSession::saved().await.map(|s| s.map(Instance::new)).map_err(JsError::Error)
        }))
    }

    /// Forget the saved token locally without revoking it in Apifox.
    pub fn delete_apifox_token() -> Result<Later<()>, JsError> {
        Ok(Later::new(async { ApifoxSession::delete().await.map_err(JsError::Error) }))
    }

    /// Parse explicit Collection Runner input for the Apifox preview.
    pub fn apifox_dataset(raw: String) -> Result<String, JsError> {
        let rows = runner::parse_dataset(&raw).map_err(JsError::Error)?;
        serde_json::to_string(&rows).map_err(|e| JsError::Error(e.to_string()))
    }

    /// Exports the full project specification as an OpenAPI 3.1.0 YAML document.
    pub fn export_openapi(root_path: String) -> Result<String, JsError> {
        let project = workspace::get_cached_or_load_project(Path::new(&root_path), None)
            .map_err(JsError::Error)?;
        Ok(interop::export_openapi_doc(&project))
    }

    /// Exports a self-contained single-file interactive HTML documentation page.
    pub fn export_html(root_path: String) -> Result<String, JsError> {
        let project = workspace::get_cached_or_load_project(Path::new(&root_path), None)
            .map_err(JsError::Error)?;
        Ok(interop::export_html_doc(&project))
    }

    /// Render the same scoped snapshot as the folder preview, without reloading the entire project.
    pub fn export_folder_doc(project: ProjectData, format: String) -> Result<String, JsError> {
        interop::export_folder_doc(project, &format).map_err(JsError::Error)
    }

    /// Writes exported documentation content to disk (relative to project root or absolute path).
    pub fn write_export_file(
        root_path: String,
        target_path: String,
        content: String,
    ) -> Result<Later<String>, JsError> {
        Ok(spawn_io(async move {
            workspace::write_export_file(Path::new(&root_path), &target_path, &content)
        }))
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
            body_type: "msgpack".to_owned(),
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
        let saved = reloaded_ep.cases.iter().find(|c| c.id == "vip_order").unwrap();
        assert_eq!(saved.body_type, "msgpack");
        assert_eq!(saved.body, new_case.body);
        assert_eq!(reloaded_ep.body_type, http_ep.body_type);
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

        // Verify MDN non-shorthand (QUERY, TRACE) and custom (PURGE) HTTP methods across all codegen targets
        for custom_method in ["QUERY", "PURGE", "TRACE"] {
            let mut custom_ep = EndpointDoc::default();
            custom_ep.kind = ProtocolKind::Http;
            custom_ep.method = custom_method.to_owned();
            custom_ep.path = "https://cdn.example.com/cache/item-1".to_owned();

            let c_curl = interop::generate_code(&custom_ep, &ProjectData::default(), "", "curl");
            let c_rust = interop::generate_code(&custom_ep, &ProjectData::default(), "", "rust");
            let c_ts = interop::generate_code(&custom_ep, &ProjectData::default(), "", "typescript");
            let c_py = interop::generate_code(&custom_ep, &ProjectData::default(), "", "python");
            let c_go = interop::generate_code(&custom_ep, &ProjectData::default(), "", "go");

            assert!(c_curl.contains(&format!("curl -X {custom_method}")));
            assert!(c_rust.contains(&format!("Method::from_bytes(b\"{custom_method}\")")));
            assert!(c_ts.contains(&format!("method: \"{custom_method}\"")));
            assert!(c_py.contains(&format!("httpx.request(\"{custom_method}\"")));
            assert!(c_go.contains(&format!("http.NewRequest(\"{custom_method}\"")));
        }
    }

    #[test]
    fn imported_bodies_keep_encoding_and_public_docs_omit_file_bytes() {
        let binary =
            interop::parse_curl("curl --data-binary @/tmp/example https://example.test").unwrap();
        assert_eq!(binary.method, "POST");
        assert_eq!(binary.body_type, "binary");
        assert!(binary.body.is_empty());
        let mut ep = interop::parse_curl(
            r#"curl -F 'q=hello world' -F upload=@/tmp/local.bin https://example.test/upload"#,
        )
        .unwrap();
        assert_eq!(ep.body_type, "form-data");
        assert!(!ep.body.contains("local.bin"));
        assert!(engine::body::encode(&ep, &BTreeMap::new(), &mut vec![]).is_err());
        ep.body = r#"[{"key":"q","value":"hello world"},{"key":"upload","file":{"name":"x.bin","base64":"AP8BQQ=="}}]"#.into();
        let project = ProjectData {
            endpoints: vec![ep.clone()],
            ..Default::default()
        };
        let curl = interop::generate_code(&ep, &project, "", "curl");
        assert!(curl.contains("multipart/form-data; boundary="));
        assert!(curl.contains("--data-binary @-"));
        let openapi = interop::export_openapi_doc(&project);
        assert!(openapi.contains("multipart/form-data"));
        for output in [
            openapi,
            interop::export_markdown_doc(&project),
            interop::export_html_doc(&project),
        ] {
            assert!(output.contains("hello world"));
            assert!(!output.contains("AP8BQQ=="));
            assert!(!output.contains("base64"));
        }
        let form = interop::parse_curl("curl -d 'q=a+b&x=%26' https://example.test").unwrap();
        assert_eq!(form.body_type, "x-www-form-urlencoded");
        let ts = interop::generate_code(&form, &project, "", "ts");
        assert!(ts.contains("application/x-www-form-urlencoded"));
        assert!(ts.contains(r#"body: "q=a+b&x=%26""#));
    }

    #[tokio::test]
    async fn http_body_types_on_the_wire() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (tx, mut rx) = tokio::sync::mpsc::channel(1);
        let server = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let service = service_fn(|req: http::Request<hyper::body::Incoming>| {
                    let tx = tx.clone();
                    async move {
                        let (parts, body) = req.into_parts();
                        let payload = body.collect().await.unwrap().to_bytes();
                        tx.send((parts.headers, payload)).await.unwrap();
                        Ok::<_, std::convert::Infallible>(Response::new(Full::new(Bytes::from(
                            "ok",
                        ))))
                    }
                });
                let _ = hyper::server::conn::http1::Builder::new()
                    .keep_alive(false)
                    .serve_connection(TokioIo::new(stream), service)
                    .await;
            }
        });
        let file = r#"{"name":"a.bin","base64":"AP8BQQ=="}"#;
        let multipart =
            format!(r#"[{{"key":"note","value":"hello"}},{{"key":"upload","file":{file}}}]"#);
        for (kind, source, mime) in [
            ("none", "stale draft", ""),
            ("json", r#"{"name":"{{name}}"}"#, "application/json"),
            ("text", "Hello {{name}}", "text/plain; charset=utf-8"),
            ("xml", "<name>{{name}}</name>", "application/xml"),
            ("binary", file, "application/octet-stream"),
            ("form-data", &multipart, "multipart/form-data"),
            (
                "x-www-form-urlencoded",
                r#"[{"key":"q","value":"{{name}}"},{"key":"q","value":"1+2"},{"key":"x","enabled":false}]"#,
                "application/x-www-form-urlencoded",
            ),
            (
                "graphql",
                r#"{"query":"query Q { id }","variables":"{\"id\":42}","operationName":"Q"}"#,
                "application/json",
            ),
            (
                "msgpack",
                r#"{"id":42,"items":[true,null]}"#,
                "application/msgpack",
            ),
        ] {
            let endpoint = EndpointDoc {
                kind: ProtocolKind::Http,
                method: "POST".into(),
                path: format!("http://{addr}/"),
                body_type: kind.into(),
                body: source.into(),
                ..Default::default()
            };
            let result = engine::http::execute_http(ExecuteRequestOptions {
                endpoint,
                extra_vars: BTreeMap::from([("name".to_owned(), "a & b".to_owned())]),
                ..Default::default()
            })
            .await
            .unwrap();
            assert_eq!(result.status_code, 200);
            let (headers, data) = rx.recv().await.unwrap();
            let ct = headers
                .get("content-type")
                .map(|v| v.to_str().unwrap())
                .unwrap_or("");
            if kind != "form-data" {
                assert_eq!(ct, mime, "{kind}");
            }
            match kind {
                "none" => assert!(data.is_empty()),
                "json" => assert_eq!(data, r#"{"name":"a & b"}"#),
                "text" => assert_eq!(data, "Hello a & b"),
                "xml" => assert_eq!(data, "<name>a & b</name>"),
                "binary" => assert_eq!(&data[..], &[0, 255, 1, 65]),
                "x-www-form-urlencoded" => assert_eq!(data, "q=a+%26+b&q=1%2B2"),
                "form-data" => {
                    let boundary = ct.strip_prefix("multipart/form-data; boundary=").unwrap();
                    let head = format!(
                        "--{boundary}\r\nContent-Disposition: form-data; name=\"note\"\r\n\r\nhello\r\n\
                         --{boundary}\r\nContent-Disposition: form-data; name=\"upload\"; filename=\"a.bin\"\r\n\
                         Content-Type: application/octet-stream\r\n\r\n"
                    );
                    let tail = format!("\r\n--{boundary}--\r\n");
                    assert_eq!(
                        &data[..],
                        [head.as_bytes(), &[0, 255, 1, 65], tail.as_bytes()].concat()
                    );
                }
                "graphql" => assert_eq!(
                    serde_json::from_slice::<serde_json::Value>(&data).unwrap(),
                    serde_json::json!({"query":"query Q { id }","variables":{"id":42},"operationName":"Q"})
                ),
                "msgpack" => assert_eq!(
                    rmp_serde::from_slice::<serde_json::Value>(&data).unwrap(),
                    serde_json::json!({"id":42,"items":[true,null]})
                ),
                _ => unreachable!(),
            }
        }
        server.abort();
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
                            ": 心跳\r\n\r\n",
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
        let mut response = None;
        let mut raw = String::new();
        let mut received = 0;
        while let Some(batch) = session.pull_next_batch().await {
            response = batch.http_response.or(response);
            raw.push_str(&batch.body_delta);
            received += batch.received_bytes;
            if let Some(tel) = batch.ai_telemetry {
                latest_tel = Some(tel);
            }
            if batch.state == "closed" || batch.state == "error" {
                break;
            }
        }
        let tel = latest_tel.expect("expected AI telemetry");
        let response = response.unwrap();
        assert_eq!(response.status_code, 200);
        assert_eq!(response.http_version, "HTTP/1.1");
        assert_eq!(response.remote_addr, addr.to_string());
        assert!(response.timing.ttfb_us > 0);
        assert!(raw.starts_with(": 心跳\r\n\r\ndata: "));
        assert!(raw.ends_with("data: [DONE]\n\n"));
        assert_eq!(received, raw.len() as u64);
        assert!(tel.ttft_ms > 0);
        assert_eq!(tel.reasoning_text, "Checking order...");
        assert_eq!(tel.content_text, "Order ORD_1 is **paid**.");
        assert_eq!(tel.tool_calls.len(), 1);
        assert_eq!(tel.tool_calls[0].name, "query_order_by_id");
        assert_eq!(tel.total_tokens, 30);
    }

    #[tokio::test]
    async fn aisse_preserves_http_error_and_split_utf8() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let payload = r#"{"error":"未授权"}"#;
        let (resume, wait) = tokio::sync::oneshot::channel();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = [0; 4096];
            socket.read(&mut request).await.unwrap();
            let head = format!("HTTP/1.1 401 Unauthorized\r\nX-Test: one\r\nX-Test: two\r\nContent-Length: {}\r\n\r\n", payload.len());
            socket.write_all(head.as_bytes()).await.unwrap();
            let split = payload.find('未').unwrap() + 1;
            socket.write_all(&payload.as_bytes()[..split]).await.unwrap();
            wait.await.unwrap();
            socket.write_all(&payload.as_bytes()[split..]).await.unwrap();
        });
        let session = engine::aisse::start_aisse_session(ExecuteRequestOptions {
            endpoint: EndpointDoc {
                kind: ProtocolKind::Aisse,
                path: format!("http://{addr}/"),
                ..Default::default()
            },
            ..Default::default()
        });
        let mut resume = Some(resume);
        let mut raw = String::new();
        let mut received = 0;
        let mut response = None;
        while let Some(batch) = session.pull_next_batch().await {
            response = batch.http_response.or(response);
            raw.push_str(&batch.body_delta);
            received += batch.received_bytes;
            if received > 0 && let Some(sender) = resume.take() {
                assert_eq!(response.as_ref().unwrap().status_code, 401);
                sender.send(()).unwrap();
            }
            if batch.state == "error" {
                assert_eq!(batch.error, "HTTP 401 Unauthorized");
                assert!(batch.download_us > 0);
                assert_eq!(raw, payload);
                assert_eq!(received, payload.len() as u64);
                assert_eq!(response.unwrap().headers.iter().filter(|header| header.key == "x-test").count(), 2);
                return;
            }
        }
        panic!("missing HTTP error");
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
    async fn grpc_proto_sources_and_reflection_are_independent() {
        let root = temp_dir("grpc_sources");
        workspace::seed_demo_project(&root).unwrap();
        let dirs = vec!["./protos".to_owned(), "./protos".to_owned()];
        let files = engine::grpc::project_proto_files(&root, &dirs);
        assert_eq!(files, [Path::new("order/v1/order.proto")]);
        let (_, all) = engine::grpc::compile_proto_pool(&root, &dirs, "").unwrap();
        assert_eq!(all[0].file_name, "order/v1/order.proto");
        let picked = root.join("protos/order/v1/order.proto");
        let (_, local) = engine::grpc::compile_proto_pool(Path::new(""), &[], picked.to_str().unwrap()).unwrap();
        assert_eq!(local[0].methods.len(), 2);

        // Even if an old document contains a valid file, reflection errors must surface.
        let mut project = workspace::load_project_readonly(&root, None).unwrap();
        let mut ep = project.endpoints.iter().find(|e| e.kind == ProtocolKind::Grpc).unwrap().clone();
        ep.grpc_schema_mode = "reflection".into();
        ep.path.clear();
        project.environments.clear();
        assert!(engine::grpc::discover_grpc_services(&project, "", &ep).await.is_err());
        assert!(!workspace::serialize_endpoint_yaml(&ep).unwrap().contains("proto_file:"));
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[tokio::test]
    async fn grpc_engine_protox_unary_and_server_streaming_over_http2() {
        use prost::Message;
        use prost_types::{FileDescriptorProto, FileDescriptorSet};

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

        // The reflection server sends only the requested file. The response message
        // lives behind a public import, and the gateway annotations aren't published.
        let mut service = pool.file_descriptor_protos().next().unwrap().clone();
        let reply_index = service.message_type.iter().position(|m| m.name() == "OrderReply").unwrap();
        let reply = FileDescriptorProto {
            name: Some("order/v1/reply.proto".into()),
            package: service.package.clone(),
            syntax: service.syntax.clone(),
            message_type: vec![service.message_type.remove(reply_index)],
            ..Default::default()
        };
        let types = FileDescriptorProto {
            name: Some("order/v1/types.proto".into()),
            dependency: vec!["google/gateway/annotations.proto".into(), reply.name().into()],
            public_dependency: vec![1],
            ..Default::default()
        };
        service.dependency = vec!["google/gateway/annotations.proto".into(), types.name().into()];
        let descriptors = [service, types, reply].map(|file| {
            FileDescriptorSet { file: vec![file] }.encode_to_vec()
        });
        let reply_desc_srv = reply_desc.clone();
        let event_desc_srv = event_desc.clone();
        let server = tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                let descriptors = descriptors.clone();
                let r_desc = reply_desc_srv.clone();
                let e_desc = event_desc_srv.clone();
                tokio::spawn(async move {
                    let io = TokioIo::new(stream);
                    let _ = hyper::server::conn::http2::Builder::new(TokioExecutor::new())
                        .serve_connection(
                            io,
                            service_fn(move |req: http::Request<hyper::body::Incoming>| {
                                let descriptors = descriptors.clone();
                                let r_desc = r_desc.clone();
                                let e_desc = e_desc.clone();
                                async move {
                                    let path = req.uri().path().to_owned();
                                    let body = req.into_body().collect().await.unwrap().to_bytes();
                                    if path.ends_with("/ServerReflectionInfo") {
                                        fn field(number: u8, data: &[u8]) -> Vec<u8> {
                                            let mut out = vec![(number << 3) | 2];
                                            prost::encoding::encode_varint(data.len() as u64, &mut out);
                                            out.extend_from_slice(data);
                                            out
                                        }
                                        let frames = engine::grpc::unwrap_grpc_frames(&body);
                                        let mut responses = Vec::new();
                                        for request in frames {
                                            let response = match request[0] >> 3 {
                                                7 => field(6, &field(1, &field(1, b"order.v1.OrderService"))),
                                                4 => field(4, &descriptors[0]),
                                                3 if request == field(3, b"google/gateway/annotations.proto") =>
                                                    field(7, &[8, 5]), // NOT_FOUND
                                                3 if request == field(3, b"order/v1/types.proto") =>
                                                    field(4, &descriptors[1]),
                                                3 if request == field(3, b"order/v1/reply.proto") =>
                                                    field(4, &descriptors[2]),
                                                _ => panic!("unexpected reflection query"),
                                            };
                                            responses.extend_from_slice(&engine::grpc::wrap_grpc_frame(&response));
                                        }
                                        return Ok(Response::builder()
                                            .status(StatusCode::OK)
                                            .header("content-type", "application/grpc+proto")
                                            .header("grpc-status", "0")
                                            .body(Full::new(Bytes::from(responses)))
                                            .unwrap());
                                    }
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
        // Reflection needs only a configured service address, without an RPC or file path.
        let mut reflected = unary_ep.clone();
        reflected.grpc_schema_mode = "reflection".into();
        reflected.grpc_proto_file.clear();
        reflected.path.clear();
        reflected.service = "rpc".into();
        let project = ProjectData {
            environments: vec![EnvironmentDoc {
                id: "dev".into(),
                services: BTreeMap::from([("rpc".into(), addr.to_string())]),
                ..Default::default()
            }],
            ..Default::default()
        };
        let remote = engine::grpc::discover_grpc_services(&project, "dev", &reflected).await.unwrap();
        assert_eq!(remote[0].full_name, "order.v1.OrderService");
        assert_eq!(remote[0].methods[1].call_type, "server_streaming");
        reflected.path = format!("http://{addr}");
        let reflected_result = engine::grpc::execute_grpc_unary(ExecuteRequestOptions {
            endpoint: reflected,
            ..Default::default()
        }).await.unwrap();
        assert!(reflected_result.body.contains("ORD_77"));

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

        server.abort();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn postman_and_apifox_import_plus_openapi_and_html_export() {
        let root = temp_dir("interop_phase4");
        workspace::seed_demo_project(&root).unwrap();

        let fp_before = workspace::compute_project_fingerprint(&root).unwrap();

        // 1. Import Postman Environment JSON (including secret variable -> .env.local)
        let pm_env = r#"{
            "name": "QA Sandbox",
            "_postman_variable_scope": "environment",
            "values": [
                {"key": "baseUrl", "value": "https://qa.example.com", "enabled": true},
                {"key": "QA_SECRET", "value": "top-secret-42", "type": "secret", "enabled": true}
            ]
        }"#;
        let env_paths = interop::import_postman_or_apifox(&root, pm_env).unwrap();
        assert!(env_paths.iter().any(|p| p.contains("qa_sandbox.yaml")));
        assert!(env_paths.iter().any(|p| p.contains(".env.local")));

        // 2. Import Postman Collection v2.1 JSON (nested folder + saved response -> SavedCase)
        let pm_col = r#"{
            "info": {
                "name": "Billing API",
                "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"
            },
            "variable": [
                {"key": "billing_ver", "value": "v2"}
            ],
            "item": [
                {
                    "name": "Invoices",
                    "item": [
                        {
                            "name": "Create Invoice",
                            "request": {
                                "method": "POST",
                                "header": [{"key": "X-Org", "value": "acme"}],
                                "auth": {"type": "bearer", "bearer": [{"key": "token", "value": "{{QA_SECRET}}"}]},
                                "url": {
                                    "raw": "{{baseUrl}}/v2/invoices?currency=USD",
                                    "query": [{"key": "currency", "value": "USD"}]
                                },
                                "body": {"mode": "raw", "raw": "{\"amount\": 199}"}
                            },
                            "response": [
                                {
                                    "name": "Success 201",
                                    "code": 201,
                                    "body": "{\"invoice_id\":\"INV_1\",\"paid\":true}"
                                }
                            ]
                        }
                    ]
                }
            ]
        }"#;
        let col_paths = interop::import_postman_or_apifox(&root, pm_col).unwrap();
        assert_eq!(col_paths.len(), 1);

        // 3. Import Apifox JSON (schema + env + collection)
        let apifox_json = r#"{
            "apifoxProject": "1.0.0",
            "dataSchemas": [
                {
                    "name": "InvoiceModel",
                    "description": "账单模型",
                    "jsonSchema": {"type": "object", "properties": {"id": {"type": "string"}}}
                }
            ],
            "apiCollection": [
                {
                    "name": "结算中心",
                    "items": [
                        {
                            "name": "Query Settlement",
                            "api": {
                                "method": "get",
                                "path": "/v1/settlements",
                                "parameters": {
                                    "query": [{"name": "page", "type": "integer", "example": "1", "required": true}]
                                }
                            }
                        }
                    ]
                }
            ]
        }"#;
        let af_paths = interop::import_postman_or_apifox(&root, apifox_json).unwrap();
        assert!(af_paths.iter().any(|p| p.contains("invoicemodel.schema.yaml")));
        assert!(af_paths.iter().any(|p| p.contains("query_settlement.http.yaml")));

        let fp_after = workspace::compute_project_fingerprint(&root).unwrap();
        assert_ne!(fp_before, fp_after);

        // 4. Reload project and verify OpenAPI 3.1 YAML + Single-file HTML exports
        let proj = workspace::load_project(&root, Some("qa_sandbox")).unwrap();
        assert_eq!(
            proj.local_secrets.get("QA_SECRET").map(String::as_str),
            Some("top-secret-42")
        );
        let inv_ep = proj
            .endpoints
            .iter()
            .find(|e| e.name == "Create Invoice")
            .expect("Postman endpoint imported");
        assert_eq!(inv_ep.cases.len(), 1);
        assert_eq!(inv_ep.auth.auth_type, "bearer");

        let oas = interop::export_openapi_doc(&proj);
        assert!(oas.contains("openapi: 3.1.0"));
        assert!(oas.contains("/v2/invoices:"));
        assert!(oas.contains("InvoiceModel:"));
        assert!(oas.contains("x-wiredeck-streams:"));

        let html = interop::export_html_doc(&proj);
        assert!(html.starts_with("<!DOCTYPE html>"));
        assert!(html.contains("Create Invoice"));
        assert!(html.contains("filterNav"));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn data_driven_and_concurrent_runner_with_percentiles() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let io = TokioIo::new(stream);
                    let _ = hyper::server::conn::http1::Builder::new()
                        .serve_connection(
                            io,
                            service_fn(|req: http::Request<hyper::body::Incoming>| async move {
                                let path = req.uri().path().to_owned();
                                let body_bytes = req
                                    .into_body()
                                    .collect()
                                    .await
                                    .map(|b| b.to_bytes())
                                    .unwrap_or_default();
                                if path == "/login" {
                                    let resp = Response::builder()
                                        .status(StatusCode::OK)
                                        .header("content-type", "application/json")
                                        .body(Full::new(Bytes::from(
                                            r#"{"token":"chained_tok_99"}"#,
                                        )))
                                        .unwrap();
                                    Ok::<_, hyper::Error>(resp)
                                } else {
                                    let body_str = String::from_utf8_lossy(&body_bytes).to_string();
                                    let resp = Response::builder()
                                        .status(StatusCode::OK)
                                        .header("content-type", "application/json")
                                        .body(Full::new(Bytes::from(body_str)))
                                        .unwrap();
                                    Ok::<_, hyper::Error>(resp)
                                }
                            }),
                        )
                        .await;
                });
            }
        });

        let root = temp_dir("runner_phase4");
        workspace::create_new_project(&root, "Runner Suite").unwrap();
        let mut svcs = BTreeMap::new();
        svcs.insert("default".to_owned(), format!("http://{addr}"));
        workspace::save_environment(
            &root,
            &EnvironmentDoc {
                id: "local".to_owned(),
                name: "Local".to_owned(),
                color: "#22c55e".to_owned(),
                services: svcs,
                ..Default::default()
            },
        )
        .unwrap();

        // Step 1: Login extracts `session_tok`
        workspace::save_endpoint_spec(
            &root,
            &EndpointDoc {
                rel_path: "collections/flow/01_login.http.yaml".to_owned(),
                folder_path: "collections/flow".to_owned(),
                kind: ProtocolKind::Http,
                name: "01 Login".to_owned(),
                service: "default".to_owned(),
                method: "POST".to_owned(),
                path: "/login".to_owned(),
                body: r#"{"user":"{{user}}"}"#.to_owned(),
                pipeline: crate::model::PipelineSpec {
                    extract: vec![crate::model::ExtractRule {
                        var_name: "session_tok".to_owned(),
                        source: "body.jsonpath".to_owned(),
                        expr: "$.token".to_owned(),
                    }],
                    assertions: vec![crate::model::AssertionRule {
                        name: "Status 200".to_owned(),
                        expr: "status == 200".to_owned(),
                        enabled: true,
                    }],
                    ..Default::default()
                },
                ..Default::default()
            },
        )
        .unwrap();

        // Step 2: Echo verifies both chained `{{session_tok}}` AND CSV `{{sku}}`
        workspace::save_endpoint_spec(
            &root,
            &EndpointDoc {
                rel_path: "collections/flow/02_order.http.yaml".to_owned(),
                folder_path: "collections/flow".to_owned(),
                kind: ProtocolKind::Http,
                name: "02 Create Order".to_owned(),
                service: "default".to_owned(),
                method: "POST".to_owned(),
                path: "/orders".to_owned(),
                body: r#"{"tok":"{{session_tok}}","sku":"{{sku}}"}"#.to_owned(),
                pipeline: crate::model::PipelineSpec {
                    assertions: vec![
                        crate::model::AssertionRule {
                            name: "Chained token injected".to_owned(),
                            expr: "$.tok == chained_tok_99".to_owned(),
                            enabled: true,
                        },
                        crate::model::AssertionRule {
                            name: "SKU present".to_owned(),
                            expr: "$.sku contains SKU_".to_owned(),
                            enabled: true,
                        },
                    ],
                    ..Default::default()
                },
                ..Default::default()
            },
        )
        .unwrap();

        let csv_data = "user,sku\nalice,SKU_A\nbob,SKU_B\ncharlie,SKU_C\n";
        let report = runner::execute_collection_run(CollectionRunOptions {
            root_path: root.to_string_lossy().into_owned(),
            env_id: "local".to_owned(),
            folder_filter: "collections/flow".to_owned(),
            concurrency: 1,
            dataset_text: csv_data.to_owned(),
            run_saved_cases: false,
        })
        .await
        .unwrap();

        assert_eq!(report.iterations, 3);
        assert_eq!(report.total, 6);
        assert_eq!(report.passed, 6);
        assert_eq!(report.failed, 0);
        assert!(report.p99_ms >= report.p50_ms);

        // Also test concurrent execution mode (4 workers)
        let concurrent_rep = runner::execute_collection_run(CollectionRunOptions {
            root_path: root.to_string_lossy().into_owned(),
            env_id: "local".to_owned(),
            folder_filter: "collections/flow".to_owned(),
            concurrency: 4,
            dataset_text: r#"[{"user":"x","sku":"SKU_1","session_tok":"chained_tok_99"}]"#
                .to_owned(),
            run_saved_cases: false,
        })
        .await
        .unwrap();
        assert_eq!(concurrent_rep.total, 2);
        assert_eq!(concurrent_rep.passed, 2);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn global_settings_persistence_certs_headers_redirects_and_proxy() {
        use std::sync::{
            Arc,
            atomic::{AtomicUsize, Ordering},
        };
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        // 1. Isolated SQLite round-trip of GlobalSettings (never mutates GLOBAL_DB)
        let root = temp_dir("settings");
        let db = storage::Storage::open(&root.join("settings.db")).unwrap();
        let mut custom = GlobalSettings::default();
        assert_eq!(custom.theme, "system");
        custom.language = "en-US".to_owned();
        custom.theme = "light".to_owned();
        custom.font_scale = 1.1;
        custom.proxy.mode = "http".to_owned();
        custom.proxy.url = "http://127.0.0.1:7890".to_owned();
        custom.proxy.bypass = "localhost".to_owned();
        custom.request.follow_redirects = false;
        custom.request.send_no_cache = true;
        custom.request.default_user_agent = "WiredeckTest/9.9".to_owned();
        custom.shortcuts.insert("openDiff".to_owned(), "mod+shift+d".to_owned());
        db.save_global_settings(&custom).unwrap();
        let reloaded = db.get_global_settings().unwrap();
        assert_eq!(reloaded.language, "en-US");
        assert_eq!(reloaded.theme, "light");
        assert_eq!(reloaded.proxy.mode, "http");
        assert!(!reloaded.request.follow_redirects);
        assert!(reloaded.request.send_no_cache);
        assert_eq!(
            reloaded.shortcuts.get("openDiff").map(String::as_str),
            Some("mod+shift+d")
        );

        // 2. PEM validation rejects invalid content
        assert!(engine::transport::validate_pem_bundle("not-a-pem", None).is_err());

        // 3. Loopback HTTP server checking redirects, User-Agent, and Cache-Control
        let target_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let target_addr = target_listener.local_addr().unwrap();
        tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = target_listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let io = TokioIo::new(stream);
                    let svc = service_fn(|req: http::Request<hyper::body::Incoming>| async move {
                        if req.uri().path() == "/redirect" {
                            return Ok::<_, hyper::Error>(
                                Response::builder()
                                    .status(StatusCode::FOUND)
                                    .header("Location", "/target")
                                    .body(Full::new(Bytes::new()))
                                    .unwrap(),
                            );
                        }
                        let ua = req
                            .headers()
                            .get("user-agent")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("")
                            .to_owned();
                        let cc = req
                            .headers()
                            .get("cache-control")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("")
                            .to_owned();
                        let body = serde_json::json!({ "ua": ua, "cc": cc }).to_string();
                        Ok::<_, hyper::Error>(
                            Response::builder()
                                .status(StatusCode::OK)
                                .header("Content-Type", "application/json")
                                .body(Full::new(Bytes::from(body)))
                                .unwrap(),
                        )
                    });
                    let _ = hyper::server::conn::http1::Builder::new()
                        .serve_connection(io, svc)
                        .await;
                });
            }
        });

        // follow_redirects = false stays on 302
        let mut no_redirect = GlobalSettings::default();
        no_redirect.request.follow_redirects = false;
        let ep_redirect = EndpointDoc {
            kind: ProtocolKind::Http,
            method: "GET".to_owned(),
            path: format!("http://{target_addr}/redirect"),
            ..EndpointDoc::default()
        };
        let res_302 = engine::http::execute_http_with_settings(
            ExecuteRequestOptions {
                endpoint: ep_redirect.clone(),
                ..Default::default()
            },
            &no_redirect,
        )
        .await
        .unwrap();
        assert_eq!(res_302.status_code, 302);

        // follow_redirects = true follows to 200 and sends custom UA + Cache-Control: no-cache
        let mut with_headers = GlobalSettings::default();
        with_headers.request.follow_redirects = true;
        with_headers.request.send_user_agent = true;
        with_headers.request.default_user_agent = "WiredeckTest/9.9".to_owned();
        with_headers.request.send_no_cache = true;
        let res_200 = engine::http::execute_http_with_settings(
            ExecuteRequestOptions {
                endpoint: ep_redirect,
                ..Default::default()
            },
            &with_headers,
        )
        .await
        .unwrap();
        assert_eq!(res_200.status_code, 200);
        let echoed: serde_json::Value = serde_json::from_str(&res_200.body).unwrap();
        assert_eq!(echoed["ua"], "WiredeckTest/9.9");
        assert_eq!(echoed["cc"], "no-cache");

        // 4. Loopback HTTP CONNECT proxy verifies GlobalProxyConfig tunneling + Basic auth
        let proxy_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy_addr = proxy_listener.local_addr().unwrap();
        let proxy_hits = Arc::new(AtomicUsize::new(0));
        let hits_clone = proxy_hits.clone();
        tokio::spawn(async move {
            if let Ok((mut client, _)) = proxy_listener.accept().await {
                let mut buf = [0u8; 1024];
                if let Ok(n) = client.read(&mut buf).await {
                    let req = String::from_utf8_lossy(&buf[..n]);
                    if req.starts_with("CONNECT ")
                        && req.contains("Proxy-Authorization: Basic ")
                    {
                        hits_clone.fetch_add(1, Ordering::SeqCst);
                        let target_spec = req
                            .lines()
                            .next()
                            .and_then(|l| l.split_whitespace().nth(1))
                            .unwrap_or("");
                        if let Ok(mut upstream) = tokio::net::TcpStream::connect(target_spec).await
                        {
                            let _ = client
                                .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                                .await;
                            let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
                        }
                    }
                }
            }
        });

        let mut proxied = GlobalSettings::default();
        proxied.proxy.mode = "http".to_owned();
        proxied.proxy.url = format!("http://{proxy_addr}");
        proxied.proxy.auth_enabled = true;
        proxied.proxy.username = "alice".to_owned();
        proxied.proxy.password = "secret".to_owned();
        proxied.proxy.bypass = String::new();
        let res_proxied = engine::http::execute_http_with_settings(
            ExecuteRequestOptions {
                endpoint: EndpointDoc {
                    kind: ProtocolKind::Http,
                    method: "GET".to_owned(),
                    path: format!("http://{target_addr}/target"),
                    ..EndpointDoc::default()
                },
                ..Default::default()
            },
            &proxied,
        )
        .await
        .unwrap();
        assert_eq!(res_proxied.status_code, 200);
        assert_eq!(proxy_hits.load(Ordering::SeqCst), 1);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn project_folder_settings_persistence_and_three_tier_inheritance() {
        let root = std::env::temp_dir().join(format!(
            "wiredeck_proj_folder_settings_{}",
            uuid::Uuid::new_v4()
        ));
        let created = workspace::create_new_project(&root, "Commerce Platform").unwrap();
        assert_eq!(created.version, "1.0.0");

        // 1. Save Project Settings (`project.yaml`) with version, auth, headers, query, globals, pipeline, proto_dirs
        let mut globals = BTreeMap::new();
        globals.insert("region".to_owned(), "cn-east".to_owned());
        let proj_settings = ProjectSettingsDoc {
            name: "Commerce Platform".to_owned(),
            version: "2.4.0".to_owned(),
            description: "Unified commerce APIs".to_owned(),
            default_environment: "local".to_owned(),
            auth: crate::model::AuthConfig {
                auth_type: "bearer".to_owned(),
                token: "proj_tok_123".to_owned(),
                ..Default::default()
            },
            headers: vec![
                KvParam::simple("X-Project", "commerce"),
                KvParam::simple("X-Override", "from-project"),
            ],
            query: vec![
                KvParam::simple("region", "{{region}}"),
                KvParam::simple("trace", "p1"),
                KvParam::simple("suppress_me", "yes"),
            ],
            globals,
            pipeline: crate::model::PipelineSpec {
                pre_script: "// proj pre".to_owned(),
                post_script: "// proj post".to_owned(),
                assertions: vec![crate::model::AssertionRule {
                    name: "proj_status".to_owned(),
                    expr: "status == 200".to_owned(),
                    enabled: true,
                }],
                ..Default::default()
            },
            proto_dirs: vec!["./protos".to_owned(), "./vendor/protos".to_owned()],
        };
        workspace::save_project_settings(&root, &proj_settings).unwrap();
        let proj_yaml_preview = workspace::project_settings_to_yaml_string(&proj_settings).unwrap();
        assert!(proj_yaml_preview.contains("version: 2.4.0"));

        // 2. Create parent folder & nested subfolder and configure 3-tier fields
        let parent_rel = workspace::create_folder(&root, "collections", "订单中心", "order").unwrap();
        assert_eq!(parent_rel, "collections/order");
        let sub_rel = workspace::create_folder(&root, &parent_rel, "退款管理", "refund").unwrap();
        assert_eq!(sub_rel, "collections/order/refund");

        // Duplicate create must fail safely
        assert!(workspace::create_folder(&root, &parent_rel, "重复退款", "refund").is_err());

        // Add custom service to local environment
        let mut env_doc = workspace::load_project(&root, Some("local"))
            .unwrap()
            .environments
            .into_iter()
            .next()
            .unwrap();
        env_doc
            .services
            .insert("order_svc".to_owned(), "https://orders.example.com".to_owned());
        workspace::save_environment(&root, &env_doc).unwrap();

        let parent_folder = FolderDoc {
            rel_path: parent_rel.clone(),
            name: "订单中心".to_owned(),
            description: "核心交易".to_owned(),
            order: 10,
            service: "order_svc".to_owned(),
            path_prefix: "/api/v1".to_owned(),
            auth: crate::model::AuthConfig {
                auth_type: "inherit".to_owned(),
                ..Default::default()
            },
            headers: vec![KvParam::simple("X-Override", "from-parent")],
            query: vec![KvParam::simple("trace", "f1")],
            pipeline: crate::model::PipelineSpec {
                assertions: vec![crate::model::AssertionRule {
                    name: "parent_latency".to_owned(),
                    expr: "latency_ms < 500".to_owned(),
                    enabled: true,
                }],
                ..Default::default()
            },
        };
        workspace::save_folder_doc(&root, &parent_folder).unwrap();

        let sub_folder = FolderDoc {
            rel_path: sub_rel.clone(),
            name: "退款管理".to_owned(),
            description: "售后退款".to_owned(),
            order: 20,
            service: String::new(), // inherits `order_svc` from parent!
            path_prefix: "/refunds".to_owned(),
            auth: crate::model::AuthConfig {
                auth_type: "apiKey".to_owned(),
                api_key_name: "X-Refund-Key".to_owned(),
                api_key_value: "rf_999".to_owned(),
                api_key_in: "header".to_owned(),
                ..Default::default()
            },
            headers: vec![KvParam::simple("X-Sub", "refund")],
            query: vec![KvParam::simple("sub", "true")],
            pipeline: crate::model::PipelineSpec {
                assertions: vec![crate::model::AssertionRule {
                    name: "sub_code".to_owned(),
                    expr: "$.code == 0".to_owned(),
                    enabled: true,
                }],
                ..Default::default()
            },
        };
        workspace::save_folder_doc(&root, &sub_folder).unwrap();

        let loaded = workspace::load_project(&root, Some("local")).unwrap();
        assert_eq!(loaded.version, "2.4.0");
        assert_eq!(loaded.query.len(), 3);
        assert_eq!(loaded.pipeline.assertions.len(), 1);
        assert_eq!(loaded.proto_dirs, vec!["./protos", "./vendor/protos"]);

        let (vars, _) = env::resolve_variables(&loaded, "local", &BTreeMap::new());
        // Folder live base URL combines inherited service + stacked path_prefix
        assert_eq!(
            env::resolve_folder_base_url(&sub_folder, &loaded, "local", &vars),
            "https://orders.example.com/api/v1/refunds"
        );

        // Endpoint inside subfolder inherits service, stacked path_prefix, headers, query, auth & assertions
        let mut ep = EndpointDoc {
            folder_path: sub_rel.clone(),
            kind: ProtocolKind::Http,
            method: "GET".to_owned(),
            service: String::new(),
            path: "/list".to_owned(),
            auth: crate::model::AuthConfig {
                auth_type: "inherit".to_owned(),
                ..Default::default()
            },
            headers: vec![KvParam::simple("X-Ep", "1")],
            query: vec![
                KvParam::simple("page", "2"),
                KvParam {
                    key: "suppress_me".to_owned(),
                    value: "ignored".to_owned(),
                    enabled: false,
                    ..KvParam::default()
                },
            ],
            pipeline: crate::model::PipelineSpec {
                assertions: vec![crate::model::AssertionRule {
                    name: "ep_ok".to_owned(),
                    expr: "$.ok == true".to_owned(),
                    enabled: true,
                }],
                ..Default::default()
            },
            ..EndpointDoc::default()
        };

        let url = env::resolve_endpoint_url(&ep, &loaded, "local", &vars);
        assert_eq!(
            url,
            "https://orders.example.com/api/v1/refunds/list?region=cn%2Deast&trace=f1&sub=true&page=2"
        );

        let (hdrs, _) = env::resolve_effective_headers_and_auth(&ep, &loaded, &vars);
        let hdr_map: BTreeMap<String, String> = hdrs.into_iter().collect();
        assert_eq!(hdr_map.get("X-Project").map(String::as_str), Some("commerce"));
        assert_eq!(hdr_map.get("X-Override").map(String::as_str), Some("from-parent"));
        assert_eq!(hdr_map.get("X-Sub").map(String::as_str), Some("refund"));
        assert_eq!(hdr_map.get("X-Ep").map(String::as_str), Some("1"));
        assert_eq!(hdr_map.get("X-Refund-Key").map(String::as_str), Some("rf_999"));

        // Explicit `none` on endpoint blocks inherited auth
        ep.auth.auth_type = "none".to_owned();
        let (hdrs_no_auth, _) = env::resolve_effective_headers_and_auth(&ep, &loaded, &vars);
        assert!(!hdrs_no_auth.iter().any(|(k, _)| k.eq_ignore_ascii_case("X-Refund-Key")));

        // 3-tier assertions order: project -> parent -> subfolder -> endpoint
        let assertions = env::resolve_effective_assertions(&ep, &loaded);
        let names: Vec<&str> = assertions.iter().map(|a| a.name.as_str()).collect();
        assert_eq!(names, vec!["proj_status", "parent_latency", "sub_code", "ep_ok"]);

        // OpenAPI export reflects project.version
        let oas = interop::export_openapi_doc(&loaded);
        assert!(oas.contains("version: 2.4.0"));

        // Delete subfolder safely; root collections cannot be deleted
        assert!(workspace::delete_folder(&root, "collections").is_err());
        workspace::delete_folder(&root, &sub_rel).unwrap();
        let after_del = workspace::load_project(&root, Some("local")).unwrap();
        assert!(!after_del.folders.iter().any(|f| f.rel_path == sub_rel));
        assert!(after_del.folders.iter().any(|f| f.rel_path == parent_rel));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn folder_targeted_import_supports_root_and_subfolders() {
        let root = std::env::temp_dir().join(format!(
            "wiredeck_folder_import_{}",
            uuid::Uuid::new_v4()
        ));
        workspace::create_new_project(&root, "Import Target Test").unwrap();
        let sub = workspace::create_folder(&root, "collections", "订单中心", "order").unwrap();

        // 1. cURL into root ("collections") vs subfolder ("collections/order")
        let root_curl = interop::import_curl_to_folder(
            &root,
            "curl -X GET https://api.example.com/health",
            "collections",
        )
        .unwrap();
        assert!(root_curl.starts_with("collections/"));
        assert_eq!(root_curl.matches('/').count(), 1);

        let sub_curl = interop::import_curl_to_folder(
            &root,
            "curl -X POST https://api.example.com/orders -d '{\"a\":1}'",
            &sub,
        )
        .unwrap();
        assert!(sub_curl.starts_with("collections/order/"));

        // 2. OpenAPI into subfolder (untagged -> directly inside subfolder, tagged -> nested under subfolder)
        let oas = r#"
openapi: 3.1.0
info:
  title: Sub API
  version: 1.0.0
paths:
  /ping:
    get:
      summary: Ping Order
  /refunds:
    post:
      tags: [refund]
      summary: Create Refund
"#;
        let oas_paths = interop::import_openapi_to_folder(&root, oas, &sub).unwrap();
        assert!(oas_paths.iter().any(|p| p == "collections/order/get_ping.http.yaml"));
        assert!(oas_paths
            .iter()
            .any(|p| p == "collections/order/refund/post_refunds.http.yaml"));

        // 3. Postman Collection into subfolder lands directly under that folder
        let pm = r#"{
            "info": { "name": "Ignored Wrapper" },
            "item": [
                { "name": "Cancel Order", "request": { "method": "DELETE", "url": "https://api.example.com/orders/1" } }
            ]
        }"#;
        let pm_paths = interop::import_postman_or_apifox_to_folder(&root, pm, &sub).unwrap();
        assert_eq!(pm_paths, vec!["collections/order/cancel_order.http.yaml"]);

        let loaded = workspace::load_project(&root, Some("local")).unwrap();
        assert!(loaded
            .endpoints
            .iter()
            .any(|e| e.rel_path == root_curl && e.folder_path == "collections"));
        assert!(loaded
            .endpoints
            .iter()
            .any(|e| e.rel_path == sub_curl && e.folder_path == "collections/order"));
        assert!(loaded
            .endpoints
            .iter()
            .any(|e| e.rel_path == "collections/order/cancel_order.http.yaml"
                && e.folder_path == "collections/order"));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn fetch_remote_spec_over_http_with_redirect_and_auth_and_import() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let oas_body = "openapi: 3.1.0\ninfo:\n  title: Remote API\n  version: 1.0.0\npaths:\n  /v1/items:\n    get:\n      summary: List Remote Items\n";
        let oas_clone = oas_body.to_owned();
        let server = tokio::spawn(async move {
            for _ in 0..3 {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let mut buf = [0u8; 2048];
                let n = stream.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let first_line = req.lines().next().unwrap_or("");
                if first_line.starts_with("GET /redirect ") {
                    let resp = "HTTP/1.1 302 Found\r\nLocation: /openapi.yaml\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                    let _ = stream.write_all(resp.as_bytes()).await;
                } else if first_line.starts_with("GET /openapi.yaml ") {
                    if req.contains("Authorization: Bearer secret-spec-tok")
                        || req.contains("authorization: Bearer secret-spec-tok")
                    {
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/yaml\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            oas_clone.len(),
                            oas_clone
                        );
                        let _ = stream.write_all(resp.as_bytes()).await;
                    } else {
                        let resp = "HTTP/1.1 401 Unauthorized\r\nContent-Length: 12\r\nConnection: close\r\n\r\nunauthorized";
                        let _ = stream.write_all(resp.as_bytes()).await;
                    }
                } else {
                    let resp = "HTTP/1.1 404 Not Found\r\nContent-Length: 9\r\nConnection: close\r\n\r\nnot found";
                    let _ = stream.write_all(resp.as_bytes()).await;
                }
            }
        });

        let settings = GlobalSettings::default();
        // 1. Missing auth -> HTTP 401 error
        let err = engine::http::fetch_remote_text_with_settings(
            &format!("http://{addr}/openapi.yaml"),
            &[],
            false,
            &settings,
        )
        .await
        .unwrap_err();
        assert!(err.contains("401"));

        // 2. With 302 redirect + custom Authorization header -> fetches OpenAPI YAML and imports into subfolder
        let fetched = engine::http::fetch_remote_text_with_settings(
            &format!("http://{addr}/redirect"),
            &[KvParam::simple("Authorization", "Bearer secret-spec-tok")],
            false,
            &settings,
        )
        .await
        .unwrap();
        assert!(fetched.contains("List Remote Items"));

        let root = std::env::temp_dir().join(format!(
            "wiredeck_remote_url_import_{}",
            uuid::Uuid::new_v4()
        ));
        workspace::create_new_project(&root, "URL Import Test").unwrap();
        let sub = workspace::create_folder(&root, "collections", "远程服务", "remote").unwrap();
        let imported = interop::import_openapi_to_folder(&root, &fetched, &sub).unwrap();
        assert_eq!(imported, vec!["collections/remote/get_v1_items.http.yaml"]);

        let _ = std::fs::remove_dir_all(&root);
        let _ = server.await;
    }

    #[test]
    fn expand_tilde_resolves_home_prefix() {
        let home = std::env::var_os("HOME")
            .or_else(|| std::env::var_os("USERPROFILE"))
            .map(std::path::PathBuf::from);
        if let Some(h) = home {
            assert_eq!(workspace::expand_tilde("~"), h);
            assert_eq!(
                workspace::expand_tilde("  ~/wiredeck-demo/api-docs  "),
                h.join("wiredeck-demo/api-docs")
            );
        }
        assert_eq!(
            workspace::expand_tilde("/tmp/wiredeck-abs"),
            std::path::PathBuf::from("/tmp/wiredeck-abs")
        );
    }

    #[test]
    fn swagger2_definitions_body_and_chinese_tags_import_cleanly() {
        let root = std::env::temp_dir().join(format!(
            "wiredeck_swagger2_schemas_{}",
            uuid::Uuid::new_v4()
        ));
        workspace::create_new_project(&root, "Swagger2 Test").unwrap();

        let swagger2 = r##"{
          "swagger": "2.0",
          "info": { "title": "Dashboard API", "version": "1.0.0" },
          "consumes": ["application/json"],
          "definitions": {
            "v1.BulkSaveNoteReq": {
              "type": "object",
              "required": ["note_ids"],
              "properties": {
                "note_ids": { "type": "array", "items": { "type": "string" } },
                "content": { "type": "string", "description": "备注内容" }
              }
            },
            "v1.NoteItem": {
              "type": "object",
              "properties": {
                "id": { "type": "integer" },
                "title": { "type": "string" }
              }
            },
            "v1.BulkSaveNoteResp": {
              "type": "object",
              "properties": {
                "items": { "type": "array", "items": { "$ref": "#/definitions/v1.NoteItem" } }
              }
            },
            "源数据模型": {
              "type": "object",
              "properties": {
                "source_id": { "type": "string" }
              }
            }
          },
          "paths": {
            "/api/v1/note/bulkSave": {
              "post": {
                "tags": ["Note"],
                "summary": "批量保存Note",
                "parameters": [
                  {
                    "in": "query",
                    "name": "mode",
                    "type": "string",
                    "enum": ["merge", "replace"],
                    "required": true
                  },
                  {
                    "in": "body",
                    "name": "body",
                    "required": true,
                    "schema": { "$ref": "#/definitions/v1.BulkSaveNoteReq" }
                  }
                ],
                "responses": {
                  "200": {
                    "description": "OK",
                    "schema": { "$ref": "#/definitions/v1.BulkSaveNoteResp" }
                  }
                }
              }
            },
            "/api/v1/raw/sources": {
              "post": {
                "tags": ["源数据元信息"],
                "summary": "源数据元信息列表",
                "parameters": [
                  {
                    "in": "body",
                    "name": "body",
                    "schema": { "$ref": "#/definitions/%E6%BA%90%E6%95%B0%E6%8D%AE%E6%A8%A1%E5%9E%8B" }
                  }
                ],
                "responses": { "200": { "description": "OK" } }
              }
            },
            "/api/v1/raw/list": {
              "post": {
                "tags": ["源数据元信息"],
                "summary": "源数据列表",
                "responses": { "200": { "description": "OK" } }
              }
            },
            "/api/v1/note/form": {
              "post": {
                "tags": ["Note"],
                "summary": "表单提交",
                "consumes": ["application/x-www-form-urlencoded"],
                "parameters": [
                  { "in": "formData", "name": "title", "type": "string", "required": true }
                ],
                "responses": { "200": { "description": "OK" } }
              }
            }
          }
        }"##;

        let imported1 = interop::import_openapi(&root, swagger2).unwrap();
        assert!(imported1.iter().any(|p| p.starts_with("schemas/")));

        let proj1 = workspace::load_project(&root, None).unwrap();
        assert_eq!(proj1.schemas.len(), 4);
        assert!(proj1.schemas.iter().any(|s| s.name == "v1.BulkSaveNoteReq"));
        assert!(proj1.schemas.iter().any(|s| s.name == "源数据模型"));

        let bulk = proj1
            .endpoints
            .iter()
            .find(|e| e.path == "/api/v1/note/bulkSave")
            .unwrap();
        assert_eq!(bulk.body_type, "json");
        assert_eq!(bulk.body_schema_ref, "#/definitions/v1.BulkSaveNoteReq");
        assert!(bulk.body_schema_json.contains("\"note_ids\""));
        assert!(bulk.body.contains("\"note_ids\""));
        assert!(
            bulk.response_schemas
                .get("200")
                .is_some_and(|s| s.contains("\"items\"") && s.contains("\"title\""))
        );
        assert_eq!(bulk.query.len(), 1);
        assert_eq!(bulk.query[0].enum_values, vec!["merge", "replace"]);

        // $ref resolution works for both package-qualified and percent-encoded Chinese names
        let fields = schema::extract_schema_fields(&bulk.body_schema_json, &proj1.schemas);
        assert!(fields.iter().any(|f| f.key == "note_ids" && f.required));
        assert!(fields.iter().any(|f| f.key == "content"));

        let raw_sources = proj1
            .endpoints
            .iter()
            .find(|e| e.path == "/api/v1/raw/sources")
            .unwrap();
        let raw_list = proj1
            .endpoints
            .iter()
            .find(|e| e.path == "/api/v1/raw/list")
            .unwrap();
        assert_eq!(raw_sources.folder_path, raw_list.folder_path);
        let raw_fields = schema::extract_schema_fields(&raw_sources.body_schema_json, &proj1.schemas);
        assert!(raw_fields.iter().any(|f| f.key == "source_id"));

        let form_ep = proj1
            .endpoints
            .iter()
            .find(|e| e.path == "/api/v1/note/form")
            .unwrap();
        assert_eq!(form_ep.body_type, "x-www-form-urlencoded");
        assert!(form_ep.body.contains("\"title\""));
        assert!(form_ep.body_schema_json.contains("\"title\""));

        // Re-importing is idempotent (same 4 schemas and same Chinese tag folder)
        interop::import_openapi(&root, swagger2).unwrap();
        let proj2 = workspace::load_project(&root, None).unwrap();
        assert_eq!(proj2.schemas.len(), 4);
        assert_eq!(proj2.folders.len(), proj1.folders.len());

        // Apifox numeric schema ID $ref rewrites to model name and resolves cleanly
        let apifox = r##"{
          "apifoxProject": "1.0.0",
          "schemaCollection": [
            {
              "name": "根目录",
              "items": [
                {
                  "id": 9001,
                  "name": "ApifoxUserDTO",
                  "schema": {
                    "jsonSchema": {
                      "type": "object",
                      "properties": { "uid": { "type": "string" } }
                    }
                  }
                }
              ]
            }
          ],
          "apiCollection": [
            {
              "name": "用户",
              "items": [
                {
                  "name": "获取用户",
                  "api": {
                    "method": "post",
                    "path": "/api/user",
                    "requestBody": {
                      "jsonSchema": { "$ref": "#/definitions/9001" }
                    }
                  }
                }
              ]
            }
          ]
        }"##;
        interop::import_postman_or_apifox(&root, apifox).unwrap();
        let proj3 = workspace::load_project(&root, None).unwrap();
        let apifox_ep = proj3.endpoints.iter().find(|e| e.path == "/api/user").unwrap();
        assert_eq!(apifox_ep.body_schema_ref, "#/components/schemas/ApifoxUserDTO");
        assert!(apifox_ep.body_schema_json.contains("\"uid\""));
        let apifox_fields =
            schema::extract_schema_fields(&apifox_ep.body_schema_json, &proj3.schemas);
        assert!(apifox_fields.iter().any(|f| f.key == "uid"));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn import_preview_diff_selective_commit_history_and_project_cache() {
        let root = std::env::temp_dir().join(format!(
            "wiredeck_preview_hist_{}",
            uuid::Uuid::new_v4()
        ));
        let proj_init = workspace::create_new_project(&root, "Preview History Test").unwrap();

        let spec_v1 = r##"{
          "swagger": "2.0",
          "info": { "title": "Orders", "version": "1.0" },
          "definitions": {
            "OrderItem": {
              "type": "object",
              "properties": { "id": { "type": "string" } }
            }
          },
          "paths": {
            "/v1/orders": {
              "get": {
                "summary": "List Orders",
                "responses": {
                  "200": { "description": "OK", "schema": { "$ref": "#/definitions/OrderItem" } }
                }
              }
            },
            "/v1/skip": {
              "get": {
                "summary": "Skip Endpoint",
                "responses": { "200": { "description": "OK" } }
              }
            }
          }
        }"##;

        // 1. Dry-run preview must NOT mutate disk
        let preview1 = interop::preview_import(&root, "openapi", spec_v1, "collections").unwrap();
        assert_eq!(preview1.added_count, 3); // 2 endpoints + 1 schema
        assert_eq!(preview1.modified_count, 0);
        assert_eq!(preview1.schema_count, 1);
        assert!(!root.join("collections/get_v1_orders.http.yaml").exists());
        assert!(!root.join("schemas/orderitem.schema.yaml").exists());

        // 2. Selective commit (skip `/v1/skip`) writes only selected items & records SQLite history
        let selected: Vec<model::ImportCommitFile> = preview1
            .items
            .iter()
            .filter(|i| !i.rel_path.contains("skip"))
            .map(|i| model::ImportCommitFile {
                rel_path: i.rel_path.clone(),
                new_yaml: i.new_yaml.clone(),
            })
            .collect();
        let written = interop::commit_import_preview(ImportCommitRequest {
            root_path: root.to_string_lossy().into_owned(),
            format: "openapi".to_owned(),
            source_mode: "file".to_owned(),
            source_label: "orders-swagger.json".to_owned(),
            source_url: String::new(),
            source_headers_json: "[]".to_owned(),
            insecure_tls: false,
            target_folder: "collections".to_owned(),
            raw_payload: spec_v1.to_owned(),
            files: selected,
        })
        .unwrap();
        assert_eq!(written.len(), 2);
        assert!(root.join("collections/get_v1_orders.http.yaml").exists());
        assert!(root.join("schemas/orderitem.schema.yaml").exists());
        assert!(!root.join("collections/get_v1_skip.http.yaml").exists());

        // 3. Cached project loader reflects freshly committed files
        let cached = workspace::get_cached_or_load_project(&root, None).unwrap();
        assert_eq!(cached.schemas.len(), 1);
        assert!(cached.endpoints.iter().any(|e| e.path == "/v1/orders"));

        // 4. Import history round-trips metadata & payload
        let hist = storage::with_storage(|db| db.list_import_history(&proj_init.id, 10)).unwrap();
        assert_eq!(hist.len(), 1);
        assert_eq!(hist[0].source_label, "orders-swagger.json");
        assert_eq!(hist[0].added_count, 2);
        assert_eq!(hist[0].schema_count, 1);
        assert!(hist[0].has_payload);
        let payload =
            storage::with_storage(|db| db.get_import_history_payload(&hist[0].id)).unwrap();
        assert_eq!(payload, spec_v1);

        // 5. Re-running preview on updated spec detects modified + preserved SavedCase + unchanged schema
        workspace::save_endpoint_case(
            &root,
            "collections/get_v1_orders.http.yaml",
            &SavedCase {
                id: "my_case".to_owned(),
                name: "My Saved Case".to_owned(),
                ..SavedCase::default()
            },
        )
        .unwrap();
        let spec_v2 = spec_v1.replace("List Orders", "List All Orders V2");
        let preview2 = interop::preview_import(&root, "openapi", &spec_v2, "collections").unwrap();
        let orders_item = preview2
            .items
            .iter()
            .find(|i| i.rel_path == "collections/get_v1_orders.http.yaml")
            .unwrap();
        assert_eq!(orders_item.status, "modified");
        assert_eq!(orders_item.preserved_cases_count, 1);
        assert!(orders_item.new_yaml.contains("My Saved Case"));
        let schema_item = preview2
            .items
            .iter()
            .find(|i| i.rel_path == "schemas/orderitem.schema.yaml")
            .unwrap();
        assert_eq!(schema_item.status, "unchanged");

        let _ = storage::with_storage(|db| db.clear_import_history(&proj_init.id));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn nested_and_recursive_schema_refs_preserve_descriptions_and_terminate_cycles() {
        let schemas = vec![
            SchemaDoc {
                rel_path: "schemas/commentinfo.schema.yaml".to_owned(),
                name: "v1ListDynamicCommentByCardReplyCommentInfo".to_owned(),
                description: String::new(),
                schema_json: serde_json::json!({
                    "type": "object",
                    "properties": {
                        "commentColumnName": { "type": "string", "description": "comment列名" },
                        "content": { "type": "string", "description": "comment内容" }
                    }
                })
                .to_string(),
            },
            SchemaDoc {
                rel_path: "schemas/dynamiccomment.schema.yaml".to_owned(),
                name: "ListDynamicCommentByCardReplyDynamicComment".to_owned(),
                description: String::new(),
                schema_json: serde_json::json!({
                    "type": "object",
                    "properties": {
                        "commentInfos": {
                            "type": "array",
                            "description": "comment信息",
                            "items": {
                                "$ref": "#/definitions/v1ListDynamicCommentByCardReplyCommentInfo",
                                "type": "object"
                            }
                        },
                        "id": { "type": "string", "format": "int64" }
                    }
                })
                .to_string(),
            },
            SchemaDoc {
                rel_path: "schemas/queryinfo.schema.yaml".to_owned(),
                name: "v1QueryInfo".to_owned(),
                description: String::new(),
                schema_json: serde_json::json!({
                    "type": "object",
                    "properties": {
                        "id": { "type": "string" },
                        "reQuery": {
                            "type": "array",
                            "description": "递归子查询",
                            "items": {
                                "$ref": "#/definitions/v1QueryInfo",
                                "type": "object"
                            }
                        }
                    }
                })
                .to_string(),
            },
        ];

        let idx = schema::SchemaIndex::new(&schemas);

        // 1. Multi-level Swagger 2.0 nested array<$ref> + outer description preservation
        let root_ref = serde_json::json!({
            "$ref": "#/definitions/ListDynamicCommentByCardReplyDynamicComment",
            "description": "动态评论外层说明"
        });
        let resolved = schema::deref_schema_indexed(&root_ref, &idx, 0);
        assert_eq!(
            resolved.get("x-wiredeck-ref").and_then(serde_json::Value::as_str),
            Some("#/definitions/ListDynamicCommentByCardReplyDynamicComment")
        );
        assert_eq!(
            resolved.get("description").and_then(serde_json::Value::as_str),
            Some("动态评论外层说明")
        );
        let items = &resolved["properties"]["commentInfos"]["items"];
        assert_eq!(
            items.get("x-wiredeck-ref").and_then(serde_json::Value::as_str),
            Some("#/definitions/v1ListDynamicCommentByCardReplyCommentInfo")
        );
        assert_eq!(
            items["properties"]["commentColumnName"]["description"].as_str(),
            Some("comment列名")
        );

        // 2. Recursive self-$ref terminates after 1 expansion and keeps `$ref` on the cycle edge
        let recursive_root = serde_json::json!({ "$ref": "#/definitions/v1QueryInfo" });
        let rec_resolved = schema::deref_schema_indexed(&recursive_root, &idx, 0);
        assert_eq!(
            rec_resolved.get("x-wiredeck-ref").and_then(serde_json::Value::as_str),
            Some("#/definitions/v1QueryInfo")
        );
        assert!(rec_resolved["properties"]["id"].is_object());
        let cycle_items = &rec_resolved["properties"]["reQuery"]["items"];
        assert_eq!(
            cycle_items.get("$ref").and_then(serde_json::Value::as_str),
            Some("#/definitions/v1QueryInfo")
        );
        assert!(cycle_items.get("properties").is_none());
    }

    #[tokio::test]
    async fn http_path_params_extraction_resolution_import_export_and_loopback() {
        // 1. Placeholder extraction: single braces `{id}` & segment-leading `:userId`,
        // ignoring `{{api_version}}`, `{{$uuid}}`, ports `:8080`, query params, and `:cancel` verbs.
        assert_eq!(
            env::extract_path_param_keys("/api/v2/aiTables/{id}"),
            vec!["id".to_owned()]
        );
        assert!(env::extract_path_param_keys("/anything/{{api_version}}/orders/{{$uuid}}").is_empty());
        assert_eq!(
            env::extract_path_param_keys(
                "http://127.0.0.1:8080/users/:userId/orders/{orderId}:cancel?foo={bar}&baz=:qux"
            ),
            vec!["userId".to_owned(), "orderId".to_owned()]
        );

        // 2. Resolution keeps `{id}` when empty, substitutes value + {{var}} + RFC 3986 encoding
        let mut proj = ProjectData::default();
        let mut env_services = BTreeMap::new();
        env_services.insert("default".to_owned(), "http://127.0.0.1:8080".to_owned());
        proj.environments.push(EnvironmentDoc {
            id: "local".to_owned(),
            name: "Local".to_owned(),
            services: env_services,
            ..EnvironmentDoc::default()
        });
        let mut vars = BTreeMap::new();
        vars.insert("table_key".to_owned(), "a/b c".to_owned());

        let mut ep = EndpointDoc {
            kind: ProtocolKind::Http,
            method: "GET".to_owned(),
            path: "/api/v2/aiTables/{id}".to_owned(),
            path_params: vec![KvParam {
                key: "id".to_owned(),
                value: String::new(),
                enabled: true,
                required: true,
                param_type: "string".to_owned(),
                ..KvParam::default()
            }],
            ..EndpointDoc::default()
        };
        assert_eq!(
            env::resolve_endpoint_url(&ep, &proj, "local", &vars),
            "http://127.0.0.1:8080/api/v2/aiTables/{id}"
        );
        ep.path_params[0].value = "tbl_42".to_owned();
        assert_eq!(
            env::resolve_endpoint_url(&ep, &proj, "local", &vars),
            "http://127.0.0.1:8080/api/v2/aiTables/tbl_42"
        );
        ep.path_params[0].value = "{{table_key}}".to_owned();
        assert_eq!(
            env::resolve_endpoint_url(&ep, &proj, "local", &vars),
            "http://127.0.0.1:8080/api/v2/aiTables/a%2Fb%20c"
        );

        // 3. Loading an existing .http.yaml with `{id}` and NO `spec.path` auto-populates path_params
        let root = temp_dir("path_params");
        workspace::create_new_project(&root, "Path Test").unwrap();
        let legacy_yaml = r#"schema_version: 1
kind: http
name: 获取 table 详情
status: released
method: GET
path: "/api/v2/aiTables/{id}"
auth:
  auth_type: inherit
spec: {}
"#;
        std::fs::write(root.join("collections/general/get_table.http.yaml"), legacy_yaml).unwrap();
        let loaded = workspace::load_project(&root, Some("local")).unwrap();
        let legacy_ep = loaded
            .endpoints
            .iter()
            .find(|e| e.rel_path == "collections/general/get_table.http.yaml")
            .unwrap();
        assert_eq!(legacy_ep.path_params.len(), 1);
        assert_eq!(legacy_ep.path_params[0].key, "id");
        assert!(legacy_ep.path_params[0].enabled);
        assert!(legacy_ep.path_params[0].required);

        // 4. OpenAPI import captures `in: path` metadata AND auto-syncs undeclared `{extra}`, then round-trips export
        let openapi_yaml = r#"openapi: "3.0.3"
info:
  title: Tables API
  version: "1.0.0"
paths:
  /api/v2/aiTables/{id}/items/{itemId}:
    get:
      summary: Get Table Item
      parameters:
        - name: id
          in: path
          required: true
          description: 数据表 ID
          example: "tbl_99"
          schema:
            type: string
      responses:
        "200":
          description: OK
"#;
        interop::import_openapi_to_folder(&root, openapi_yaml, "collections").unwrap();
        let after_import = workspace::load_project(&root, Some("local")).unwrap();
        let imported = after_import
            .endpoints
            .iter()
            .find(|e| e.name == "Get Table Item")
            .unwrap();
        assert_eq!(imported.path_params.len(), 2);
        assert_eq!(imported.path_params[0].key, "id");
        assert_eq!(imported.path_params[0].value, "tbl_99");
        assert_eq!(imported.path_params[0].description, "数据表 ID");
        assert!(imported.path_params[0].enabled);
        assert_eq!(imported.path_params[1].key, "itemId");
        assert!(imported.path_params[1].enabled);
        assert!(imported.path_params[1].required);

        let exported_openapi = interop::export_openapi_doc(&after_import);
        assert!(exported_openapi.contains("in: path"));
        assert!(exported_openapi.contains("name: id"));
        assert!(exported_openapi.contains("name: itemId"));

        // 5. Loopback HTTP execution sends the substituted path over the wire
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (tx, mut rx) = tokio::sync::mpsc::channel(1);
        let server = tokio::spawn(async move {
            if let Ok((stream, _)) = listener.accept().await {
                let service = service_fn(|req: http::Request<hyper::body::Incoming>| {
                    let tx = tx.clone();
                    async move {
                        tx.send(req.uri().to_string()).await.unwrap();
                        Ok::<_, std::convert::Infallible>(Response::new(Full::new(Bytes::from(
                            r#"{"ok":true}"#,
                        ))))
                    }
                });
                let _ = hyper::server::conn::http1::Builder::new()
                    .keep_alive(false)
                    .serve_connection(TokioIo::new(stream), service)
                    .await;
            }
        });

        let wire_ep = EndpointDoc {
            kind: ProtocolKind::Http,
            method: "GET".to_owned(),
            path: format!("http://{addr}/api/v2/aiTables/{{id}}"),
            path_params: vec![KvParam::simple("id", "tbl_42")],
            ..EndpointDoc::default()
        };
        let res = engine::http::execute_http(ExecuteRequestOptions {
            endpoint: wire_ep,
            ..Default::default()
        })
        .await
        .unwrap();
        assert_eq!(res.status_code, 200);
        let received_uri = rx.recv().await.unwrap();
        assert_eq!(received_uri, "/api/v2/aiTables/tbl_42");

        server.abort();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn environment_switch_service_fallback_and_hyphen_id_save() {
        let root = temp_dir("env_switch_service");
        workspace::create_new_project(&root, "Env Switch Test").unwrap();

        // 1. Existing hyphenated env file (`summit-staging.yaml`) must update in-place without duplicating
        let hyphen_path = root.join("environments/summit-staging.yaml");
        std::fs::write(
            &hyphen_path,
            "schema_version: 1\nname: Summit Staging\nservices:\n  default: http://127.0.0.1:8080\n",
        )
        .unwrap();

        let mut staging_services = std::collections::BTreeMap::new();
        staging_services.insert(
            "default".to_owned(),
            "https://summit-staging.example.com".to_owned(),
        );
        workspace::save_environment(
            &root,
            &EnvironmentDoc {
                id: "summit-staging".to_owned(),
                name: "Summit Staging".to_owned(),
                color: "#06b6d4".to_owned(),
                services: staging_services,
                ..EnvironmentDoc::default()
            },
        )
        .unwrap();
        assert!(hyphen_path.exists());
        assert!(
            !root.join("environments/summit_staging.yaml").exists(),
            "saving hyphenated env ID must not create a duplicate underscored file"
        );

        // 2. Environment where `default` was renamed to a custom service key (`summit`)
        let mut custom_services = std::collections::BTreeMap::new();
        custom_services.insert(
            "summit".to_owned(),
            "https://custom-summit.example.com".to_owned(),
        );
        workspace::save_environment(
            &root,
            &EnvironmentDoc {
                id: "custom_only".to_owned(),
                name: "Custom Only".to_owned(),
                color: "#8b5cf6".to_owned(),
                services: custom_services,
                ..EnvironmentDoc::default()
            },
        )
        .unwrap();

        let proj = workspace::load_project(&root, Some("summit-staging")).unwrap();
        let vars = std::collections::BTreeMap::new();

        // Inherited service (`service == ""`) resolves across local, hyphenated staging, and renamed-service env
        let inherited_ep = EndpointDoc {
            kind: ProtocolKind::Http,
            folder_path: "collections/general".to_owned(),
            method: "GET".to_owned(),
            service: String::new(),
            path: "/api/v1/ai/source".to_owned(),
            ..EndpointDoc::default()
        };
        assert_eq!(
            env::resolve_endpoint_url(&inherited_ep, &proj, "local", &vars),
            "http://127.0.0.1:8080/api/v1/ai/source"
        );
        assert_eq!(
            env::resolve_endpoint_url(&inherited_ep, &proj, "summit-staging", &vars),
            "https://summit-staging.example.com/api/v1/ai/source"
        );
        assert_eq!(
            env::resolve_endpoint_url(&inherited_ep, &proj, "custom_only", &vars),
            "https://custom-summit.example.com/api/v1/ai/source"
        );

        // Explicit service key missing from target env falls back to `default`, then first non-empty service
        let explicit_ep = EndpointDoc {
            kind: ProtocolKind::Http,
            folder_path: "collections/general".to_owned(),
            method: "GET".to_owned(),
            service: "order_api".to_owned(),
            path: "/api/v1/ai/source".to_owned(),
            ..EndpointDoc::default()
        };
        assert_eq!(
            env::resolve_endpoint_url(&explicit_ep, &proj, "summit-staging", &vars),
            "https://summit-staging.example.com/api/v1/ai/source"
        );
        assert_eq!(
            env::resolve_endpoint_url(&explicit_ep, &proj, "custom_only", &vars),
            "https://custom-summit.example.com/api/v1/ai/source"
        );

        // Folder base URL resolution follows the same fallback chain
        let folder = crate::model::FolderDoc {
            rel_path: "collections/general".to_owned(),
            name: "General".to_owned(),
            path_prefix: "/api/v1".to_owned(),
            ..Default::default()
        };
        assert_eq!(
            env::resolve_folder_base_url(&folder, &proj, "custom_only", &vars),
            "https://custom-summit.example.com/api/v1"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn i18n_switches_native_errors_drift_and_exports_between_zh_and_en() {
        let root = temp_dir("i18n");
        workspace::seed_demo_project(&root).unwrap();
        let proj = workspace::load_project(&root, Some("staging")).unwrap();

        let bad_binary_ep = EndpointDoc {
            kind: ProtocolKind::Http,
            method: "POST".to_owned(),
            body_type: "binary".to_owned(),
            body: String::new(),
            ..EndpointDoc::default()
        };
        let vars = BTreeMap::new();
        let expected_schema = r#"{
            "type": "object",
            "required": ["order_id"],
            "properties": {
                "order_id": { "type": "string" }
            }
        }"#;
        let actual_json = serde_json::json!({ "extra_field": 123 });

        // 1. Verify en-US localization across body errors, contract drift, and Markdown/HTML exports
        crate::i18n::with_test_language("en-US", || {
            let mut headers = Vec::new();
            let err = engine::body::encode(&bad_binary_ep, &vars, &mut headers).unwrap_err();
            assert_eq!(err, "Please choose a binary file first");

            let drift = schema::detect_contract_drift(&actual_json, expected_schema, &proj.schemas);
            assert!(drift.iter().any(|d| d.message.contains("marked required in spec")));
            assert!(drift.iter().any(|d| d.message.contains("undeclared field")));

            let md = interop::export_markdown_doc(&proj);
            assert!(md.contains("## Environments"));
            assert!(md.contains("## Endpoints"));
            assert!(!md.contains("## 接口文档"));

            let html = interop::export_html_doc(&proj);
            assert!(html.contains(r#"<html lang="en-US">"#));
            assert!(html.contains("Wiredeck API Docs"));
            assert!(html.contains("Search endpoints, paths, protocols..."));
        });

        // 2. Verify zh-CN localization across the exact same paths
        crate::i18n::with_test_language("zh-CN", || {
            let mut headers = Vec::new();
            let err = engine::body::encode(&bad_binary_ep, &vars, &mut headers).unwrap_err();
            assert_eq!(err, "请先选择二进制文件");

            let drift = schema::detect_contract_drift(&actual_json, expected_schema, &proj.schemas);
            assert!(drift.iter().any(|d| d.message.contains("文档标记为必填")));
            assert!(drift.iter().any(|d| d.message.contains("实际响应新增未声明字段")));

            let md = interop::export_markdown_doc(&proj);
            assert!(md.contains("## 环境配置 (Environments)"));
            assert!(md.contains("## 接口文档 (Endpoints)"));

            let html = interop::export_html_doc(&proj);
            assert!(html.contains(r#"<html lang="zh-CN">"#));
            assert!(html.contains("Wiredeck API 文档"));
            assert!(html.contains("搜索接口名称、路径、协议..."));
        });

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn history_replay_restores_request_params_and_response_for_new_and_legacy_records() {
        let root = temp_dir("history_replay");
        workspace::seed_demo_project(&root).unwrap();

        let rt = tokio::runtime::Runtime::new().unwrap();
        let addr = rt.block_on(async {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            tokio::spawn(async move {
                if let Ok((stream, _)) = listener.accept().await {
                    let io = TokioIo::new(stream);
                    let svc = service_fn(|req: http::Request<hyper::body::Incoming>| async move {
                        let uri = req.uri().to_string();
                        let trace = req
                            .headers()
                            .get("x-trace")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("")
                            .to_owned();
                        let body_bytes = req.into_body().collect().await.unwrap().to_bytes();
                        let req_body = String::from_utf8_lossy(&body_bytes).into_owned();
                        let payload = serde_json::json!({
                            "ok": true,
                            "uri": uri,
                            "trace": trace,
                            "reqBody": req_body,
                        })
                        .to_string();
                        Ok::<_, std::convert::Infallible>(
                            Response::builder()
                                .status(StatusCode::OK)
                                .header("content-type", "application/json")
                                .header("x-replay-check", "yes")
                                .body(Full::new(Bytes::from(payload)))
                                .unwrap(),
                        )
                    });
                    let _ = hyper::server::conn::http1::Builder::new()
                        .serve_connection(io, svc)
                        .await;
                }
            });
            addr
        });

        let mut proj = workspace::load_project(&root, Some("local")).unwrap();
        let mut custom_ep = proj
            .endpoints
            .iter()
            .find(|e| e.kind == ProtocolKind::Http)
            .unwrap()
            .clone();
        custom_ep.path = format!("http://{addr}/v1/orders/{{id}}");
        custom_ep.path_params = vec![KvParam::simple("id", "ORD_777")];
        custom_ep.query = vec![KvParam::simple("projectId", "42")];
        custom_ep.headers = vec![KvParam::simple("X-Trace", "hist-1")];
        custom_ep.body_type = "json".to_owned();
        custom_ep.body = r#"{"sku_id":"SKU_HIST","quantity":3}"#.to_owned();

        // 1. Execute HTTP request and verify recorded rich history replays request params + response
        let res = rt
            .block_on(engine::http::execute_http(ExecuteRequestOptions {
                project_root: root.to_string_lossy().into_owned(),
                project_id: proj.id.clone(),
                env_id: "local".to_owned(),
                endpoint: custom_ep.clone(),
                ..ExecuteRequestOptions::default()
            }))
            .unwrap();
        assert_eq!(res.status_code, 200);
        assert!(res.body.contains("ORD_777"));

        let hist_list = storage::with_storage(|db| db.list_history(&proj.id, 10)).unwrap();
        let recorded = hist_list
            .iter()
            .find(|h| h.id == res.history_id)
            .expect("recorded HTTP history entry");

        let replay = engine::http::reconstruct_history_replay(&proj, "local", recorded);
        assert_eq!(
            replay
                .endpoint
                .query
                .iter()
                .find(|q| q.key == "projectId")
                .map(|q| (q.value.as_str(), q.enabled)),
            Some(("42", true))
        );
        assert_eq!(
            replay
                .endpoint
                .path_params
                .iter()
                .find(|p| p.key == "id")
                .map(|p| (p.value.as_str(), p.enabled)),
            Some(("ORD_777", true))
        );
        assert_eq!(
            replay
                .endpoint
                .headers
                .iter()
                .find(|h| h.key.eq_ignore_ascii_case("x-trace"))
                .map(|h| h.value.as_str()),
            Some("hist-1")
        );
        assert_eq!(replay.endpoint.body, r#"{"sku_id":"SKU_HIST","quantity":3}"#);
        let unary = replay.unary_result.expect("replayed UnaryResult");
        assert_eq!(unary.status_code, 200);
        assert!(unary.body.contains("SKU_HIST"));
        assert!(unary.headers.iter().any(|h| h.key.eq_ignore_ascii_case("x-replay-check")));
        assert!(unary.timing.total_us > 0);

        // 2. Verify legacy pre-upgrade history row (without embedded `endpoint`, camelCase statusCode + snake_case timing)
        let mut legacy_ep = EndpointDoc {
            rel_path: "collections/order/get_ai_source.http.yaml".to_owned(),
            folder_path: "collections/order".to_owned(),
            kind: ProtocolKind::Http,
            name: "ai source列表".to_owned(),
            method: "GET".to_owned(),
            path: "/api/v1/ai/source/{id}".to_owned(),
            path_params: vec![KvParam {
                key: "id".to_owned(),
                value: String::new(),
                enabled: true,
                required: true,
                ..KvParam::default()
            }],
            query: vec![KvParam {
                key: "projectId".to_owned(),
                value: String::new(),
                enabled: true,
                param_type: "integer".to_owned(),
                description: "项目 ID".to_owned(),
                ..KvParam::default()
            }],
            ..EndpointDoc::default()
        };
        legacy_ep.service = "default".to_owned();
        proj.endpoints.push(legacy_ep);

        let legacy_entry = HistoryEntry {
            id: "legacy-hist-1".to_owned(),
            project_id: proj.id.clone(),
            asset_rel_path: "collections/order/get_ai_source.http.yaml".to_owned(),
            protocol: ProtocolKind::Http,
            method_or_rpc: "GET".to_owned(),
            target_url: "https://dashboard.example.com/api/v1/ai/source/item_88?projectId=1&extra=ok"
                .to_owned(),
            env_name: "local".to_owned(),
            status_code: 200,
            status_text: "OK".to_owned(),
            duration_ms: 11286,
            ttft_ms: 420,
            request_json: serde_json::json!({
                "method": "GET",
                "url": "https://dashboard.example.com/api/v1/ai/source/item_88?projectId=1&extra=ok",
                "headers": [["accept", "*/*"], ["x-trace", "legacy-1"]],
                "body": ""
            })
            .to_string(),
            response_json: serde_json::json!({
                "statusCode": 200,
                "statusText": "OK",
                "timing": { "dns_us": 100, "tcp_us": 200, "tls_us": 300, "ttfb_us": 420000, "download_us": 1000, "total_us": 11286000 },
                "headers": [{ "key": "content-type", "value": "application/json", "enabled": true }],
                "body": r#"{"items":[1,2]}"#
            })
            .to_string(),
            created_at: storage::now_ms(),
        };

        let legacy_replay = engine::http::reconstruct_history_replay(&proj, "local", &legacy_entry);
        let proj_id_param = legacy_replay
            .endpoint
            .query
            .iter()
            .find(|q| q.key == "projectId")
            .expect("restored projectId query param");
        assert_eq!(proj_id_param.value, "1");
        assert!(proj_id_param.enabled);
        assert_eq!(proj_id_param.description, "项目 ID");
        assert_eq!(
            legacy_replay
                .endpoint
                .query
                .iter()
                .find(|q| q.key == "extra")
                .map(|q| q.value.as_str()),
            Some("ok")
        );
        assert_eq!(
            legacy_replay
                .endpoint
                .path_params
                .iter()
                .find(|p| p.key == "id")
                .map(|p| (p.value.as_str(), p.enabled)),
            Some(("item_88", true))
        );
        assert_eq!(
            legacy_replay
                .endpoint
                .headers
                .iter()
                .find(|h| h.key.eq_ignore_ascii_case("x-trace"))
                .map(|h| h.value.as_str()),
            Some("legacy-1")
        );
        let legacy_unary = legacy_replay.unary_result.expect("replayed legacy UnaryResult");
        assert_eq!(legacy_unary.status_code, 200);
        assert_eq!(legacy_unary.timing.total_us, 11_286_000);
        assert!(legacy_unary.body.contains("\"items\""));
        assert_eq!(legacy_unary.headers.len(), 1);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn history_replay_reconstructs_legacy_grpc_reflection_target_and_rpc() {
        let entry = HistoryEntry {
            id: "legacy-grpc-1".to_owned(),
            project_id: String::new(),
            asset_rel_path: String::new(),
            protocol: ProtocolKind::Grpc,
            method_or_rpc: "order.v1.OrderService/GetOrder".to_owned(),
            target_url: "http://127.0.0.1:8080/order.v1.OrderService/GetOrder".to_owned(),
            env_name: "local".to_owned(),
            status_code: 0,
            status_text: "OK".to_owned(),
            duration_ms: 15,
            ttft_ms: 5,
            request_json: serde_json::json!({
                "body": r#"{"order_id":"ORD_42"}"#
            })
            .to_string(),
            response_json: serde_json::json!({
                "status_code": 0,
                "status_text": "OK",
                "body": r#"{"orderId":"ORD_42","status":"REFLECTED_OK"}"#
            })
            .to_string(),
            created_at: storage::now_ms(),
        };

        let replay = engine::http::reconstruct_history_replay(
            &ProjectData::default(),
            "local",
            &entry,
        );
        assert_eq!(replay.endpoint.grpc_schema_mode, "reflection");
        assert_eq!(replay.endpoint.path, "127.0.0.1:8080");
        assert_eq!(replay.endpoint.grpc_service, "order.v1.OrderService");
        assert_eq!(replay.endpoint.grpc_method, "GetOrder");
        assert_eq!(replay.endpoint.body, r#"{"order_id":"ORD_42"}"#);
        let unary = replay.unary_result.expect("replayed gRPC UnaryResult");
        assert_eq!(unary.status_code, 0);
        assert!(unary.body.contains("REFLECTED_OK"));
    }
}
