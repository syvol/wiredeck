//! Pure-Rust zero-`protoc` gRPC engine using `protox` + `prost-reflect` + `hyper` HTTP/2.
//! Supports `.proto` file compilation, gRPC Server Reflection (`v1` & `v1alpha`),
//! dynamic JSON <-> Protobuf encoding/decoding, and all 4 gRPC call modes
//! (Unary, Server Streaming, Client Streaming, Bidirectional Streaming).

mod sample;

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::{Path, PathBuf},
    pin::Pin,
    task::{Context, Poll},
    time::Instant,
};

use bytes::{Buf, BufMut, Bytes, BytesMut};
use http::{HeaderName, HeaderValue, Method, Request};
use hyper::body::{Body, Frame};
use http_body_util::{BodyExt, Full};
use hyper_util::rt::{TokioExecutor, TokioIo};
use prost_types::{FileDescriptorProto, FileDescriptorSet};
use protox::{
    Compiler,
    file::{FileResolver, GoogleFileResolver},
    prost::Message as ProstMessage,
    prost_reflect::{DescriptorPool, DynamicMessage, Kind, MessageDescriptor, SerializeOptions},
};
use tokio::sync::mpsc;

use crate::{
    engine::{
        http::load_or_default_project,
        runtime_handle,
        session::{SessionCommand, StreamSession, create_session_channel},
        transport::{connect_timed, resolve_effective_network},
    },
    env::{
        effective_service_key, find_env, interpolate, resolve_effective_headers_and_auth,
        resolve_env_service_entry, resolve_variables,
    },
    model::{
        EndpointDoc, EnvNetworkConfig, ExecuteRequestOptions, GrpcMethodInfo, GrpcServiceInfo,
        HistoryEntry, KvParam, ProjectData, ProtocolKind, UnaryResult,
    },
    pipeline, storage,
};

// ---------------------------------------------------------------------------
// Schema Discovery: Local `.proto` Compilation (`protox`) & Server Reflection
// ---------------------------------------------------------------------------

/// Compiles local `.proto` file(s) with `protox` (no external `protoc` needed)
/// and returns both the `DescriptorPool` and extracted `GrpcServiceInfo` list.
pub fn compile_proto_pool(
    project_root: &Path,
    proto_dirs: &[String],
    proto_file: &str,
) -> Result<(DescriptorPool, Vec<GrpcServiceInfo>), String> {
    let mut includes = proto_roots(project_root, proto_dirs);
    let file = Path::new(proto_file.trim());
    if file.is_absolute() && !includes.iter().any(|dir| file.starts_with(dir)) {
        if let Some(parent) = file.parent() {
            includes.insert(0, parent.to_path_buf());
        }
    }

    let mut compiler = Compiler::new(&includes)
        .map_err(|e| format!("Failed to initialize protox compiler: {e}"))?;

    if !proto_file.trim().is_empty() {
        compiler
            .open_file(proto_file.trim())
            .map_err(|e| format!("Failed to compile `{proto_file}`: {e}"))?;
    } else {
        let all_protos = project_proto_files(project_root, proto_dirs);
        if all_protos.is_empty() {
            return Err("No .proto files found in configured proto include dirs".to_owned());
        }
        compiler
            .open_files(all_protos)
            .map_err(|e| format!("Failed to compile project .proto files: {e}"))?;
    }

    describe_pool(compiler.descriptor_pool())
}

fn proto_roots(root: &Path, proto_dirs: &[String]) -> Vec<PathBuf> {
    let mut dirs: Vec<_> = proto_dirs.iter()
        .map(|d| root.join(d))
        .filter_map(|d| d.canonicalize().ok())
        .filter(|d| d.is_dir())
        .collect();
    if dirs.is_empty() && root.is_dir() {
        dirs.push(root.to_path_buf());
    }
    dirs
}

pub fn project_proto_files(root: &Path, proto_dirs: &[String]) -> Vec<PathBuf> {
    let mut files = Vec::new();
    for dir in proto_roots(root, proto_dirs) {
        collect_protos(&dir, &dir, &mut files);
    }
    files.sort();
    files.dedup();
    files
}

fn collect_protos(base: &Path, dir: &Path, out: &mut Vec<PathBuf>) {
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.filter_map(Result::ok) {
            let p = entry.path();
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() {
                collect_protos(base, &p, out);
            } else if kind.is_file() && p.extension().and_then(|s| s.to_str()) == Some("proto") {
                if let Ok(rel) = p.strip_prefix(base) {
                    out.push(rel.to_path_buf());
                }
            }
        }
    }
}

/// Discovers services & descriptors via gRPC Server Reflection (`v1`, fallback `v1alpha`).
pub async fn discover_via_reflection(
    target: &str,
    network: &EnvNetworkConfig,
) -> Result<(DescriptorPool, Vec<GrpcServiceInfo>), String> {
    let paths = [
        "/grpc.reflection.v1.ServerReflection/ServerReflectionInfo",
        "/grpc.reflection.v1alpha.ServerReflection/ServerReflectionInfo",
    ];
    let mut errors = Vec::new();

    for refl_path in paths {
        match run_reflection_path(target, refl_path, network).await {
            Ok(pair) => return Ok(pair),
            Err(e) => errors.push(e),
        }
    }
    // An unsupported v1alpha endpoint shouldn't hide a v1 descriptor error.
    errors.dedup();
    Err(errors.join("\n"))
}

async fn run_reflection_path(
    target: &str,
    refl_path: &str,
    network: &EnvNetworkConfig,
) -> Result<(DescriptorPool, Vec<GrpcServiceInfo>), String> {
    // 1. Send `list_services` (field 7, string "")
    let list_req = encode_proto_string_field(7, "");
    let list_frames = send_grpc_raw_frames(target, refl_path, &[], vec![list_req], network).await?;
    let service_names = list_frames
        .iter()
        .flat_map(|f| decode_reflection_list_services(f))
        .filter(|name| !name.starts_with("grpc.reflection."))
        .collect::<Vec<_>>();
    if service_names.is_empty() {
        return Err(format!("No services returned by reflection endpoint {refl_path}"));
    }

    // 2. Start with file_containing_symbol (4). Some servers don't include
    // transitive imports, so fetch each missing layer with file_by_filename (3).
    let mut requests = service_names
        .iter()
        .map(|s| encode_proto_string_field(4, s))
        .collect();
    let mut files = ReflectedFiles::default();
    // Bound the number of round trips even if the server keeps inventing new imports.
    const MAX_REFLECTION_BATCHES: usize = 64;
    for _ in 0..MAX_REFLECTION_BATCHES {
        let frames = send_grpc_raw_frames(target, refl_path, &[], requests, network).await?;
        requests = files.add_batch(&frames)?;
        if requests.is_empty() {
            let (pool, mut services) = describe_pool(files.into_pool()?)?;
            let advertised: HashSet<_> = service_names.into_iter().collect();
            services.retain(|s| advertised.contains(&s.full_name));
            if services.is_empty() {
                return Err(crate::i18n::tr(
                    "服务端反射未返回匹配的服务定义",
                    "Server reflection returned no matching service definitions",
                ).into());
            }
            return Ok((pool, services));
        }
    }
    Err(crate::i18n::tr(
        "服务端反射的依赖层级过深",
        "Server reflection exceeded the import depth limit",
    ).into())
}

#[derive(Default)]
struct ReflectedFiles {
    descriptors: FileDescriptorSet,
    known: HashSet<String>,
    requested: HashSet<String>,
}

impl ReflectedFiles {
    fn add_batch(&mut self, frames: &[Vec<u8>]) -> Result<Vec<Vec<u8>>, String> {
        let files = &mut self.descriptors.file;
        let mut next = files.len();
        for frame in frames {
            for raw in decode_reflection_file_descriptors(frame) {
                let file = FileDescriptorProto::decode(raw.as_slice())
                    .map_err(|e| format!("Invalid reflected file descriptor: {e}"))?;
                if self.known.insert(file.name().to_owned()) {
                    files.push(file);
                }
            }
        }

        // Inspect imports only after merging the entire batch, including files
        // returned for other services. Never resolve server paths on disk.
        let builtins = GoogleFileResolver::new();
        let mut requests = Vec::new();
        while next < files.len() {
            for name in files[next].dependency.clone() {
                if self.known.contains(&name) || !self.requested.insert(name.clone()) {
                    continue;
                }
                if let Ok(file) = builtins.open_file(&name) {
                    self.known.insert(name);
                    files.push(file.file_descriptor_proto().clone());
                } else {
                    requests.push(encode_proto_string_field(3, &name));
                }
            }
            next += 1;
        }
        Ok(requests)
    }

    fn into_pool(mut self) -> Result<DescriptorPool, String> {
        let mut missing: Vec<_> = self.requested.difference(&self.known).map(String::as_str).collect();
        if !missing.is_empty() {
            // Some registries omit files used only for custom options (e.g.
            // gateway annotations). Drop unavailable imports, but let the pool
            // validate every RPC, message field, enum and extension reference.
            missing.sort();
            for file in &mut self.descriptors.file {
                retain_known_imports(file, &self.known);
            }
        }
        DescriptorPool::from_file_descriptor_set(self.descriptors).map_err(|e| {
            if missing.is_empty() {
                format!("Invalid reflected descriptors: {e}")
            } else if crate::i18n::is_english() {
                format!("Server reflection is missing imports ({}): {e}", missing.join(", "))
            } else {
                format!("服务端反射缺少依赖文件 {}，无法解析类型。{e}", missing.join("、"))
            }
        })
    }
}

fn retain_known_imports(file: &mut FileDescriptorProto, known: &HashSet<String>) {
    // Public and weak imports are indices into dependency.
    for i in (0..file.dependency.len()).rev() {
        if known.contains(&file.dependency[i]) {
            continue;
        }
        file.dependency.remove(i);
        let removed = i as i32;
        for indices in [&mut file.public_dependency, &mut file.weak_dependency] {
            indices.retain(|&idx| idx != removed);
            for idx in indices {
                if *idx > removed {
                    *idx -= 1;
                }
            }
        }
    }
}

fn describe_pool(mut pool: DescriptorPool) -> Result<(DescriptorPool, Vec<GrpcServiceInfo>), String> {
    sample::register_any_payload(&mut pool)?;
    // Map (file_name, path) -> leading_comments for source docs
    let mut comment_map: HashMap<(String, Vec<i32>), String> = HashMap::new();
    for f in pool.file_descriptor_protos() {
        let fname = f.name.clone().unwrap_or_default();
        if let Some(sci) = &f.source_code_info {
            for loc in &sci.location {
                if let Some(c) = &loc.leading_comments {
                    let clean = c.trim().to_owned();
                    if !clean.is_empty() {
                        comment_map.insert((fname.clone(), loc.path.clone()), clean);
                    }
                }
            }
        }
    }

    let mut services = Vec::new();
    for file in pool.files() {
        let fname = file.name().to_owned();
        for (svc_idx, svc) in file.services().enumerate() {
            let svc_doc = comment_map
                .get(&(fname.clone(), vec![6, svc_idx as i32]))
                .cloned()
                .unwrap_or_default();
            let mut methods = Vec::new();
            for (m_idx, m) in svc.methods().enumerate() {
                let call_type = match (m.is_client_streaming(), m.is_server_streaming()) {
                    (false, false) => "unary",
                    (false, true) => "server_streaming",
                    (true, false) => "client_streaming",
                    (true, true) => "bidi_streaming",
                };
                let method_doc = comment_map
                    .get(&(fname.clone(), vec![6, svc_idx as i32, 2, m_idx as i32]))
                    .cloned()
                    .unwrap_or_default();
                let input_desc = m.input();
                let sample_json = sample::request_json(&input_desc);
                let input_fields = extract_message_fields(&input_desc);

                methods.push(GrpcMethodInfo {
                    name: m.name().to_owned(),
                    call_type: call_type.to_owned(),
                    input_type: input_desc.full_name().to_owned(),
                    output_type: m.output().full_name().to_owned(),
                    doc_comment: method_doc,
                    sample_json,
                    input_fields,
                });
            }
            services.push(GrpcServiceInfo {
                full_name: svc.full_name().to_owned(),
                file_name: fname.clone(),
                doc_comment: svc_doc,
                methods,
            });
        }
    }
    Ok((pool, services))
}

fn extract_message_fields(desc: &MessageDescriptor) -> Vec<KvParam> {
    desc.fields()
        .map(|f| {
            let type_name = match f.kind() {
                Kind::Double | Kind::Float => "number",
                Kind::Int32
                | Kind::Int64
                | Kind::Uint32
                | Kind::Uint64
                | Kind::Sint32
                | Kind::Sint64
                | Kind::Fixed32
                | Kind::Fixed64
                | Kind::Sfixed32
                | Kind::Sfixed64 => "integer",
                Kind::Bool => "boolean",
                Kind::String => "string",
                Kind::Bytes => "bytes",
                Kind::Message(m) => return KvParam {
                    key: f.json_name().to_owned(),
                    param_type: m.full_name().to_owned(),
                    enabled: true,
                    ..KvParam::default()
                },
                Kind::Enum(e) => {
                    let vals = e.values().map(|v| v.name().to_owned()).collect();
                    return KvParam {
                        key: f.json_name().to_owned(),
                        param_type: "enum".to_owned(),
                        enum_values: vals,
                        enabled: true,
                        ..KvParam::default()
                    };
                }
            };
            KvParam {
                key: f.json_name().to_owned(),
                param_type: type_name.to_owned(),
                enabled: true,
                ..KvParam::default()
            }
        })
        .collect()
}

/// Discovers gRPC services for an endpoint (proto file or Server Reflection).
pub async fn discover_grpc_services(
    project: &ProjectData,
    env_id: &str,
    endpoint: &EndpointDoc,
) -> Result<Vec<GrpcServiceInfo>, String> {
    if endpoint.grpc_schema_mode == "reflection" {
        let (vars, _) = resolve_variables(project, env_id, &BTreeMap::new());
        let target = resolve_grpc_target(endpoint, project, env_id, &vars);
        let settings = storage::load_global_settings();
        let network = resolve_effective_network(
            find_env(project, env_id).map(|e| &e.network),
            &settings,
            30_000,
        );
        return discover_via_reflection(&target, &network).await.map(|(_, services)| services);
    }
    let root = Path::new(&project.root_path);
    let (_, svcs) = compile_proto_pool(root, &project.proto_dirs, &endpoint.grpc_proto_file)?;
    Ok(svcs)
}

// ---------------------------------------------------------------------------
// Unary & Streaming gRPC Execution over HTTP/2
// ---------------------------------------------------------------------------

/// Executes a Unary gRPC RPC dynamically (JSON -> Protobuf -> HTTP/2 -> JSON).
pub async fn execute_grpc_unary(opts: ExecuteRequestOptions) -> Result<UnaryResult, String> {
    let project = load_or_default_project(&opts);
    let (vars, _) = resolve_variables(&project, &opts.env_id, &opts.extra_vars);
    let settings = storage::load_global_settings();
    let network = resolve_effective_network(
        find_env(&project, &opts.env_id).map(|e| &e.network),
        &settings,
        30_000,
    );

    let target = resolve_grpc_target(&opts.endpoint, &project, &opts.env_id, &vars);
    let (pool, _) = load_descriptor_pool(&opts.endpoint, &project, &target, &network).await?;

    let svc = pool
        .get_service_by_name(&opts.endpoint.grpc_service)
        .ok_or_else(|| format!("gRPC service `{}` not found in descriptors", opts.endpoint.grpc_service))?;
    let method = svc
        .methods()
        .find(|m| m.name() == opts.endpoint.grpc_method)
        .ok_or_else(|| format!("gRPC method `{}` not found", opts.endpoint.grpc_method))?;

    let json_req = interpolate(&opts.endpoint.body, &vars);
    let req_bytes = encode_json_to_proto(&method.input(), &json_req)?;
    let (metadata, _) = resolve_effective_headers_and_auth(&opts.endpoint, &project, &vars);
    let grpc_path = format!("/{}/{}", svc.full_name(), method.name());

    let start = Instant::now();
    let (host, port, use_tls) = parse_grpc_target(&target)?;
    let alpn = if use_tls {
        vec![b"h2".to_vec()]
    } else {
        Vec::new()
    };
    let connected = connect_timed(&host, port, use_tls, alpn, &network).await?;
    let mut timing = connected.timing;
    let remote_addr = connected.remote_addr;
    let tls_summary = connected.tls_summary;

    let scheme = if use_tls { "https" } else { "http" };
    let uri = format!("{scheme}://{host}:{port}{grpc_path}");
    let framed_req = wrap_grpc_frame(&req_bytes);

    let mut builder = Request::builder()
        .method(Method::POST)
        .uri(&uri)
        .header("content-type", "application/grpc+proto")
        .header("te", "trailers");
    for (k, v) in &metadata {
        if let (Ok(hn), Ok(hv)) = (
            HeaderName::from_bytes(k.to_ascii_lowercase().as_bytes()),
            HeaderValue::from_str(v),
        ) {
            builder = builder.header(hn, hv);
        }
    }
    let req = builder
        .body(Full::new(framed_req))
        .map_err(|e| format!("gRPC request build error: {e}"))?;

    let io = TokioIo::new(connected.stream);
    let (mut sender, conn) = hyper::client::conn::http2::handshake(TokioExecutor::new(), io)
        .await
        .map_err(|e| format!("HTTP/2 handshake failed: {e}"))?;
    tokio::spawn(async move {
        let _ = conn.await;
    });

    let ttfb_start = Instant::now();
    let resp = sender
        .send_request(req)
        .await
        .map_err(|e| format!("gRPC invocation failed: {e}"))?;
    timing.ttfb_us = ttfb_start.elapsed().as_micros().max(1) as u64;

    let headers: Vec<KvParam> = resp
        .headers()
        .iter()
        .map(|(k, v)| KvParam::simple(k.to_string(), v.to_str().unwrap_or("").to_owned()))
        .collect();

    let dl_start = Instant::now();
    let collected = resp
        .into_body()
        .collect()
        .await
        .map_err(|e| format!("gRPC body read failed: {e}"))?;
    timing.download_us = dl_start.elapsed().as_micros().max(1) as u64;
    timing.total_us = start.elapsed().as_micros().max(1) as u64;

    let trailers: Vec<KvParam> = collected
        .trailers()
        .map(|tr| {
            tr.iter()
                .map(|(k, v)| KvParam::simple(k.to_string(), v.to_str().unwrap_or("").to_owned()))
                .collect()
        })
        .unwrap_or_default();

    let (grpc_status, grpc_msg) = extract_grpc_status(&headers, &trailers);
    let raw_bytes = collected.to_bytes();
    let size_bytes = raw_bytes.len() as u64;

    let frames = unwrap_grpc_frames(&raw_bytes);
    let body = if let Some(first) = frames.first() {
        decode_proto_to_json(&method.output(), first)?
    } else if !grpc_msg.is_empty() {
        serde_json::json!({ "grpcStatus": grpc_status, "message": grpc_msg }).to_string()
    } else {
        "{}".to_owned()
    };

    let extracted = pipeline::run_extractors(
        &opts.endpoint.pipeline.extract,
        grpc_status,
        &headers,
        &body,
    );
    let effective_assertions = crate::env::resolve_effective_assertions(&opts.endpoint, &project);
    let assertions = pipeline::run_assertions(
        &effective_assertions,
        grpc_status,
        timing.total_us / 1000,
        timing.ttfb_us / 1000,
        &headers,
        &body,
    );

    let history_id = uuid::Uuid::new_v4().to_string();
    let result = UnaryResult {
        history_id: history_id.clone(),
        protocol: ProtocolKind::Grpc,
        resolved_url: uri.clone(),
        status_code: grpc_status,
        status_text: if grpc_msg.is_empty() {
            grpc_status_name(grpc_status).to_owned()
        } else {
            format!("{} ({grpc_msg})", grpc_status_name(grpc_status))
        },
        http_version: "HTTP/2 (gRPC)".to_owned(),
        remote_addr,
        tls_summary,
        timing: timing.clone(),
        headers,
        trailers,
        body: body.clone(),
        size_bytes,
        assertions,
        extracted_vars: extracted,
        ..UnaryResult::default()
    };

    let req_snap = serde_json::json!({
        "body": json_req,
        "endpoint": crate::engine::http::sanitize_endpoint_for_history(&opts.endpoint),
    })
    .to_string();
    let resp_snap = serde_json::to_string(&result).unwrap_or_else(|_| body.clone());
    let _ = storage::with_storage(|db| {
        db.record_history(&HistoryEntry {
            id: history_id,
            project_id: opts.project_id.clone(),
            asset_rel_path: opts.endpoint.rel_path.clone(),
            protocol: ProtocolKind::Grpc,
            method_or_rpc: format!("{}/{}", svc.full_name(), method.name()),
            target_url: uri,
            env_name: opts.env_id.clone(),
            status_code: grpc_status,
            status_text: grpc_status_name(grpc_status).to_owned(),
            duration_ms: (timing.total_us / 1000) as i64,
            ttft_ms: (timing.ttfb_us / 1000) as i64,
            request_json: req_snap,
            response_json: resp_snap,
            created_at: storage::now_ms(),
        })
    });

    Ok(result)
}

/// Starts a streaming gRPC session (Server Streaming, Client Streaming, or Bidi Streaming).
pub fn start_grpc_session(opts: ExecuteRequestOptions) -> StreamSession {
    let (session, emitter, mut cmd_rx, cancel) = create_session_channel();

    runtime_handle().spawn(async move {
        let project = load_or_default_project(&opts);
        let (vars, _) = resolve_variables(&project, &opts.env_id, &opts.extra_vars);
        let settings = storage::load_global_settings();
        let network = resolve_effective_network(
            find_env(&project, &opts.env_id).map(|e| &e.network),
            &settings,
            30_000,
        );

        let target = resolve_grpc_target(&opts.endpoint, &project, &opts.env_id, &vars);
        emitter.emit_state("connecting", "").await;

        let (pool, _) = match load_descriptor_pool(&opts.endpoint, &project, &target, &network).await
        {
            Ok(p) => p,
            Err(e) => {
                emitter.emit_state("error", e).await;
                return;
            }
        };
        let Some(svc) = pool.get_service_by_name(&opts.endpoint.grpc_service) else {
            emitter
                .emit_state(
                    "error",
                    format!("gRPC service `{}` not found", opts.endpoint.grpc_service),
                )
                .await;
            return;
        };
        let Some(method) = svc
            .methods()
            .find(|m| m.name() == opts.endpoint.grpc_method)
        else {
            emitter
                .emit_state(
                    "error",
                    format!("gRPC method `{}` not found", opts.endpoint.grpc_method),
                )
                .await;
            return;
        };

        let input_desc = method.input();
        let output_desc = method.output();
        let is_client_streaming = method.is_client_streaming();
        let grpc_path = format!("/{}/{}", svc.full_name(), method.name());

        let (host, port, use_tls) = match parse_grpc_target(&target) {
            Ok(t) => t,
            Err(e) => {
                emitter.emit_state("error", e).await;
                return;
            }
        };
        let alpn = if use_tls {
            vec![b"h2".to_vec()]
        } else {
            Vec::new()
        };
        let connected = match connect_timed(&host, port, use_tls, alpn, &network).await {
            Ok(c) => c,
            Err(e) => {
                emitter.emit_state("error", e).await;
                return;
            }
        };

        let scheme = if use_tls { "https" } else { "http" };
        let uri = format!("{scheme}://{host}:{port}{grpc_path}");
        let (metadata, _) = resolve_effective_headers_and_auth(&opts.endpoint, &project, &vars);

        let (req_tx, req_rx) = mpsc::channel::<Bytes>(64);
        let req_body = ChannelBody { rx: req_rx };

        // Send initial body message right away
        let initial_json = interpolate(&opts.endpoint.body, &vars);
        if !initial_json.trim().is_empty() {
            match encode_json_to_proto(&input_desc, &initial_json) {
                Ok(pb) => {
                    let _ = req_tx.send(wrap_grpc_frame(&pb)).await;
                    emitter
                        .emit_frame("outgoing", "grpc.msg", method.name(), initial_json)
                        .await;
                }
                Err(e) => {
                    emitter.emit_state("error", e).await;
                    return;
                }
            }
        }
        let mut req_tx_opt = if is_client_streaming {
            Some(req_tx)
        } else {
            drop(req_tx); // close client stream immediately for server_streaming / unary
            None
        };

        let mut builder = Request::builder()
            .method(Method::POST)
            .uri(&uri)
            .header("content-type", "application/grpc+proto")
            .header("te", "trailers");
        for (k, v) in &metadata {
            if let (Ok(hn), Ok(hv)) = (
                HeaderName::from_bytes(k.to_ascii_lowercase().as_bytes()),
                HeaderValue::from_str(v),
            ) {
                builder = builder.header(hn, hv);
            }
        }
        let req = match builder.body(req_body) {
            Ok(r) => r,
            Err(e) => {
                emitter.emit_state("error", e.to_string()).await;
                return;
            }
        };

        let io = TokioIo::new(connected.stream);
        let (mut sender, conn) =
            match hyper::client::conn::http2::handshake(TokioExecutor::new(), io).await {
                Ok(p) => p,
                Err(e) => {
                    emitter
                        .emit_state("error", format!("HTTP/2 handshake failed: {e}"))
                        .await;
                    return;
                }
            };
        tokio::spawn(async move {
            let _ = conn.await;
        });

        let resp = match sender.send_request(req).await {
            Ok(r) => r,
            Err(e) => {
                emitter
                    .emit_state("error", format!("gRPC stream failed: {e}"))
                    .await;
                return;
            }
        };

        emitter.emit_state("active", "").await;
        let init_headers: Vec<KvParam> = resp
            .headers()
            .iter()
            .map(|(k, v)| KvParam::simple(k.to_string(), v.to_str().unwrap_or("").to_owned()))
            .collect();

        let mut resp_body = resp.into_body();
        let mut frame_buf = BytesMut::new();
        let mut trailers: Vec<KvParam> = Vec::new();

        loop {
            tokio::select! {
                _ = cancel.cancelled() => {
                    drop(req_tx_opt.take());
                    emitter.emit_state("closed", "").await;
                    break;
                }
                maybe_cmd = cmd_rx.recv() => {
                    match maybe_cmd {
                        Some(SessionCommand::SendText(raw)) => {
                            let rendered = interpolate(&raw, &vars);
                            if let Some(tx) = req_tx_opt.as_ref() {
                                match encode_json_to_proto(&input_desc, &rendered) {
                                    Ok(pb) => {
                                        let _ = tx.send(wrap_grpc_frame(&pb)).await;
                                        emitter.emit_frame("outgoing", "grpc.msg", method.name(), rendered).await;
                                    }
                                    Err(e) => {
                                        emitter.emit_frame("system", "grpc.error", "", e).await;
                                    }
                                }
                            }
                        }
                        Some(SessionCommand::HalfClose) => {
                            drop(req_tx_opt.take());
                            emitter.emit_frame("system", "grpc.lifecycle", "", "Client stream half-closed".to_owned()).await;
                        }
                        Some(SessionCommand::CallMcpTool { reply, .. }) => {
                            let _ = reply.send(Err("Not an MCP session".to_owned()));
                        }
                        None => {
                            drop(req_tx_opt.take());
                        }
                    }
                }
                next_chunk = resp_body.frame() => {
                    match next_chunk {
                        Some(Ok(frame)) => {
                            match frame.into_data() {
                                Ok(data) => {
                                    frame_buf.extend_from_slice(&data);
                                    while frame_buf.len() >= 5 {
                                        let len = u32::from_be_bytes([
                                            frame_buf[1], frame_buf[2], frame_buf[3], frame_buf[4],
                                        ]) as usize;
                                        if frame_buf.len() < 5 + len {
                                            break;
                                        }
                                        frame_buf.advance(5);
                                        let msg_bytes = frame_buf.split_to(len);
                                        match decode_proto_to_json(&output_desc, &msg_bytes) {
                                            Ok(json_out) => {
                                                emitter.emit_frame("incoming", "grpc.msg", output_desc.name(), json_out).await;
                                            }
                                            Err(e) => {
                                                emitter.emit_frame("system", "grpc.error", "", e).await;
                                            }
                                        }
                                    }
                                }
                                Err(frame) => {
                                    if let Ok(tr) = frame.into_trailers() {
                                        for (k, v) in tr.iter() {
                                            trailers.push(KvParam::simple(k.to_string(), v.to_str().unwrap_or("").to_owned()));
                                        }
                                    }
                                }
                            }
                        }
                        Some(Err(e)) => {
                            emitter.emit_state("error", format!("gRPC read error: {e}")).await;
                            break;
                        }
                        None => {
                            let (status, msg) = extract_grpc_status(&init_headers, &trailers);
                            emitter.emit_grpc_close(status, msg, trailers).await;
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

// ---------------------------------------------------------------------------
// Helpers: Framing, Protobuf Encode/Decode, Reflection Wire Helpers
// ---------------------------------------------------------------------------

struct ChannelBody {
    rx: mpsc::Receiver<Bytes>,
}

impl Body for ChannelBody {
    type Data = Bytes;
    type Error = std::convert::Infallible;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Self::Data>, Self::Error>>> {
        match self.rx.poll_recv(cx) {
            Poll::Ready(Some(bytes)) => Poll::Ready(Some(Ok(Frame::data(bytes)))),
            Poll::Ready(None) => Poll::Ready(None),
            Poll::Pending => Poll::Pending,
        }
    }
}

async fn load_descriptor_pool(
    endpoint: &EndpointDoc,
    project: &ProjectData,
    target: &str,
    network: &EnvNetworkConfig,
) -> Result<(DescriptorPool, Vec<GrpcServiceInfo>), String> {
    if endpoint.grpc_schema_mode == "reflection" {
        return discover_via_reflection(target, network).await;
    }
    let root = Path::new(&project.root_path);
    compile_proto_pool(root, &project.proto_dirs, &endpoint.grpc_proto_file)
}

fn resolve_grpc_target(
    endpoint: &EndpointDoc,
    project: &ProjectData,
    env_id: &str,
    vars: &BTreeMap<String, String>,
) -> String {
    let raw_path = interpolate(endpoint.path.trim(), vars);
    // Legacy RPC paths and proto files use the environment. An explicit target
    // must win even when malformed so we never silently call another server.
    if !raw_path.is_empty() && !raw_path.starts_with('/') && !raw_path.ends_with(".proto") {
        return raw_path;
    }
    let svc_key = effective_service_key(endpoint, &project.folders);
    if let Some((_, base)) =
        find_env(project, env_id).and_then(|e| resolve_env_service_entry(e, &svc_key))
    {
        return interpolate(base, vars);
    }
    raw_path
}

fn parse_grpc_target(target: &str) -> Result<(String, u16, bool), String> {
    let t = target.trim();
    if t.starts_with("https://") || t.starts_with("http://") {
        let u = url::Url::parse(t).map_err(|e| format!("Invalid gRPC target `{t}`: {e}"))?;
        let use_tls = u.scheme() == "https";
        let host = u.host_str().ok_or("gRPC target missing host")?.to_owned();
        let port = u
            .port_or_known_default()
            .unwrap_or(if use_tls { 443 } else { 50051 });
        return Ok((host, port, use_tls));
    }
    let (host, port_str) = t
        .rsplit_once(':')
        .ok_or_else(|| format!("Invalid gRPC host:port `{t}`"))?;
    let port: u16 = port_str
        .parse()
        .map_err(|_| format!("Invalid gRPC port `{port_str}`"))?;
    Ok((host.to_owned(), port, port == 443))
}

/// Encodes a JSON string into Protobuf binary bytes using a `prost_reflect::MessageDescriptor`.
pub fn encode_json_to_proto(desc: &MessageDescriptor, json_str: &str) -> Result<Vec<u8>, String> {
    let clean = if json_str.trim().is_empty() {
        "{}"
    } else {
        json_str
    };
    let mut deserializer = serde_json::de::Deserializer::from_str(clean);
    let msg = DynamicMessage::deserialize(desc.clone(), &mut deserializer)
        .map_err(|e| format!("JSON -> Protobuf encode error for `{}`: {e}", desc.full_name()))?;
    Ok(msg.encode_to_vec())
}

/// Decodes Protobuf binary bytes into pretty JSON using a `prost_reflect::MessageDescriptor`.
pub fn decode_proto_to_json(desc: &MessageDescriptor, bytes: &[u8]) -> Result<String, String> {
    let msg = DynamicMessage::decode(desc.clone(), bytes)
        .map_err(|e| format!("Protobuf decode error for `{}`: {e}", desc.full_name()))?;
    message_to_json(&msg)
}

fn message_to_json(msg: &DynamicMessage) -> Result<String, String> {
    let mut out = Vec::new();
    let mut ser = serde_json::Serializer::pretty(&mut out);
    let opts = SerializeOptions::new()
        .skip_default_fields(false)
        .stringify_64_bit_integers(false);
    msg.serialize_with_options(&mut ser, &opts)
        .map_err(|e| format!("Protobuf -> JSON format error: {e}"))?;
    String::from_utf8(out).map_err(|e| e.to_string())
}

/// Wraps a raw Protobuf payload in a 5-byte uncompressed gRPC frame (`[0, len_be_u32]`).
pub fn wrap_grpc_frame(payload: &[u8]) -> Bytes {
    let mut buf = BytesMut::with_capacity(5 + payload.len());
    buf.put_u8(0);
    buf.put_u32(payload.len() as u32);
    buf.extend_from_slice(payload);
    buf.freeze()
}

/// Unwraps one or more 5-byte gRPC frames from a concatenated byte buffer.
pub fn unwrap_grpc_frames(mut bytes: &[u8]) -> Vec<Vec<u8>> {
    let mut out = Vec::new();
    while bytes.len() >= 5 {
        let len = u32::from_be_bytes([bytes[1], bytes[2], bytes[3], bytes[4]]) as usize;
        bytes = &bytes[5..];
        if bytes.len() < len {
            break;
        }
        out.push(bytes[..len].to_vec());
        bytes = &bytes[len..];
    }
    out
}

fn extract_grpc_status(headers: &[KvParam], trailers: &[KvParam]) -> (i32, String) {
    let find = |name: &str| {
        trailers
            .iter()
            .chain(headers.iter())
            .find(|h| h.key.eq_ignore_ascii_case(name))
            .map(|h| h.value.clone())
    };
    let status = find("grpc-status")
        .and_then(|s| s.parse::<i32>().ok())
        .unwrap_or(0);
    let msg = find("grpc-message")
        .map(|m| {
            percent_encoding::percent_decode_str(&m)
                .decode_utf8_lossy()
                .into_owned()
        })
        .unwrap_or_default();
    (status, msg)
}

fn grpc_status_name(code: i32) -> &'static str {
    match code {
        0 => "OK",
        1 => "CANCELLED",
        2 => "UNKNOWN",
        3 => "INVALID_ARGUMENT",
        4 => "DEADLINE_EXCEEDED",
        5 => "NOT_FOUND",
        7 => "PERMISSION_DENIED",
        12 => "UNIMPLEMENTED",
        13 => "INTERNAL",
        14 => "UNAVAILABLE",
        16 => "UNAUTHENTICATED",
        _ => "GRPC_STATUS",
    }
}

// Minimal raw HTTP/2 gRPC frame exchange helper used by Server Reflection.
async fn send_grpc_raw_frames(
    target: &str,
    path: &str,
    metadata: &[(String, String)],
    messages: Vec<Vec<u8>>,
    network: &EnvNetworkConfig,
) -> Result<Vec<Vec<u8>>, String> {
    let (host, port, use_tls) = parse_grpc_target(target)?;
    let alpn = if use_tls { vec![b"h2".to_vec()] } else { Vec::new() };
    let connected = connect_timed(&host, port, use_tls, alpn, network).await?;
    let scheme = if use_tls { "https" } else { "http" };
    let uri = format!("{scheme}://{host}:{port}{path}");

    let mut body_buf = BytesMut::new();
    for m in &messages {
        body_buf.extend_from_slice(&wrap_grpc_frame(m));
    }

    let mut builder = Request::builder()
        .method(Method::POST)
        .uri(&uri)
        .header("content-type", "application/grpc+proto")
        .header("te", "trailers");
    for (k, v) in metadata {
        if let (Ok(hn), Ok(hv)) = (
            HeaderName::from_bytes(k.as_bytes()),
            HeaderValue::from_str(v),
        ) {
            builder = builder.header(hn, hv);
        }
    }
    let req = builder
        .body(Full::new(body_buf.freeze()))
        .map_err(|e| e.to_string())?;

    let io = TokioIo::new(connected.stream);
    let (mut sender, conn) = hyper::client::conn::http2::handshake(TokioExecutor::new(), io)
        .await
        .map_err(|e| e.to_string())?;
    tokio::spawn(async move {
        let _ = conn.await;
    });
    let resp = sender.send_request(req).await.map_err(|e| e.to_string())?;
    let collected = resp
        .into_body()
        .collect()
        .await
        .map_err(|e| e.to_string())?;
    Ok(unwrap_grpc_frames(&collected.to_bytes()))
}

// Tiny Protobuf wire encoder/decoder for `ServerReflectionRequest`/`Response`
fn encode_proto_string_field(field_num: u32, s: &str) -> Vec<u8> {
    let mut buf = Vec::new();
    encode_varint(((field_num << 3) | 2) as u64, &mut buf);
    encode_varint(s.len() as u64, &mut buf);
    buf.extend_from_slice(s.as_bytes());
    buf
}

fn encode_varint(mut v: u64, out: &mut Vec<u8>) {
    loop {
        let mut b = (v & 0x7f) as u8;
        v >>= 7;
        if v != 0 {
            b |= 0x80;
            out.push(b);
        } else {
            out.push(b);
            break;
        }
    }
}

fn read_varint(mut buf: &[u8]) -> Option<(u64, &[u8])> {
    let mut val = 0u64;
    let mut shift = 0;
    while !buf.is_empty() && shift < 64 {
        let b = buf[0];
        buf = &buf[1..];
        val |= ((b & 0x7f) as u64) << shift;
        if (b & 0x80) == 0 {
            return Some((val, buf));
        }
        shift += 7;
    }
    None
}

fn parse_length_delimited_fields(mut buf: &[u8]) -> Vec<(u32, Vec<u8>)> {
    let mut out = Vec::new();
    while let Some((tag, rest)) = read_varint(buf) {
        let field_num = (tag >> 3) as u32;
        let wire_type = (tag & 7) as u8;
        buf = rest;
        match wire_type {
            0 => {
                if let Some((_, next)) = read_varint(buf) {
                    buf = next;
                } else {
                    break;
                }
            }
            1 => {
                if buf.len() < 8 {
                    break;
                }
                buf = &buf[8..];
            }
            2 => {
                if let Some((len, next)) = read_varint(buf) {
                    let len = len as usize;
                    if next.len() < len {
                        break;
                    }
                    out.push((field_num, next[..len].to_vec()));
                    buf = &next[len..];
                } else {
                    break;
                }
            }
            5 => {
                if buf.len() < 4 {
                    break;
                }
                buf = &buf[4..];
            }
            _ => break,
        }
    }
    out
}

fn decode_reflection_list_services(resp_bytes: &[u8]) -> Vec<String> {
    let mut names = Vec::new();
    // ServerReflectionResponse.list_services_response = field 6
    for (fnum, payload) in parse_length_delimited_fields(resp_bytes) {
        if fnum == 6 {
            // ListServiceResponse.service = repeated field 1
            for (sfnum, svc_bytes) in parse_length_delimited_fields(&payload) {
                if sfnum == 1 {
                    // ServiceResponse.name = field 1
                    for (nfnum, nbytes) in parse_length_delimited_fields(&svc_bytes) {
                        if nfnum == 1 {
                            if let Ok(name) = String::from_utf8(nbytes) {
                                names.push(name);
                            }
                        }
                    }
                }
            }
        }
    }
    names
}

fn decode_reflection_file_descriptors(resp_bytes: &[u8]) -> Vec<Vec<u8>> {
    let mut files = Vec::new();
    // ServerReflectionResponse.file_descriptor_response = field 4
    for (fnum, payload) in parse_length_delimited_fields(resp_bytes) {
        if fnum == 4 {
            // FileDescriptorResponse.file_descriptor_proto = repeated field 1
            for (ffnum, fbytes) in parse_length_delimited_fields(&payload) {
                if ffnum == 1 {
                    files.push(fbytes);
                }
            }
        }
    }
    files
}

#[cfg(test)]
mod tests {
    use super::*;
    use prost_types::{DescriptorProto, MethodDescriptorProto, ServiceDescriptorProto};

    #[test]
    fn grpc_manual_target_overrides_environment() {
        let project = ProjectData {
            environments: vec![crate::model::EnvironmentDoc {
                id: "dev".into(),
                services: BTreeMap::from([("orders".into(), "env:50051".into())]),
                ..Default::default()
            }],
            ..Default::default()
        };
        let resolve = |path: &str| {
            let endpoint = EndpointDoc {
                service: "orders".into(),
                path: path.into(),
                ..Default::default()
            };
            resolve_grpc_target(&endpoint, &project, "dev", &BTreeMap::new())
        };
        for path in ["", "/Order/Get", "order.proto"] {
            assert_eq!(resolve(path), "env:50051");
        }
        for host in ["localhost:50052", "https://manual:8443", "manual:bad"] {
            assert_eq!(resolve(host), host);
        }
    }

    fn reflection_frame(files: Vec<FileDescriptorProto>) -> Vec<u8> {
        // FileDescriptorResponse and FileDescriptorSet both encode files as field 1.
        let mut frame = vec![(4 << 3) | 2];
        FileDescriptorSet { file: files }.encode_length_delimited(&mut frame).unwrap();
        frame
    }

    fn request_example(source: &str) -> serde_json::Value {
        let source = format!("{source}\nservice Example {{ rpc Get(Request) returns (Request); }}");
        let file = protox::file::File::from_source("request.proto", &source).unwrap();
        let frame = reflection_frame(vec![file.file_descriptor_proto().clone()]);
        let mut files = ReflectedFiles::default();
        assert!(files.add_batch(&[frame]).unwrap().is_empty());
        let (pool, services) = describe_pool(files.into_pool().unwrap()).unwrap();
        let input = pool.get_message_by_name("Request").unwrap();
        let sample = &services[0].methods[0].sample_json;
        encode_json_to_proto(&input, sample).unwrap();
        serde_json::from_str(sample).unwrap()
    }

    #[test]
    fn grpc_example_expands_messages_maps_lists_and_presence_fields() {
        let sample = request_example(r#"
            syntax = "proto3";
            enum State { UNKNOWN = 0; READY = 1; }
            message Item { optional string item_id = 1; repeated State states = 2; }
            message Request {
                Item primary = 1;
                repeated Item items = 2;
                map<string, Item> index = 3;
                map<bool, int64> counts = 4;
                map<int32, string> labels = 5;
                optional bool include_details = 6;
                oneof filter { string search_term = 7; int32 offset = 8; }
                optional int32 page_size = 9 [json_name = "limit"];
                repeated bytes payloads = 10;
            }
        "#);
        let item = serde_json::json!({"itemId": "", "states": ["UNKNOWN"]});
        assert_eq!(sample, serde_json::json!({
            "primary": item, "items": [item], "index": {"key": item},
            "counts": {"false": 0}, "labels": {"0": ""},
            "includeDetails": false, "searchTerm": "", "limit": 0, "payloads": [""]
        }));
    }

    #[test]
    fn grpc_example_uses_protojson_for_well_known_types() {
        let sample = request_example(r#"
            syntax = "proto3";
            import "google/protobuf/any.proto";
            import "google/protobuf/duration.proto";
            import "google/protobuf/field_mask.proto";
            import "google/protobuf/struct.proto";
            import "google/protobuf/timestamp.proto";
            import "google/protobuf/wrappers.proto";
            message Request {
                google.protobuf.Timestamp created_at = 1;
                google.protobuf.Duration timeout = 2;
                google.protobuf.BoolValue enabled = 3;
                google.protobuf.FieldMask mask = 4;
                google.protobuf.Struct metadata = 5;
                google.protobuf.ListValue values = 6;
                google.protobuf.Any payload = 7;
            }
        "#);
        assert_eq!(sample, serde_json::json!({
            "createdAt": "1970-01-01T00:00:00Z", "timeout": "0s", "enabled": false,
            "mask": "", "metadata": {"key": "value"}, "values": ["value"],
            "payload": {"@type": "type.googleapis.com/google.protobuf.Empty", "value": {}}
        }));
    }

    #[test]
    fn grpc_example_respects_proto2_defaults_and_stops_recursive_messages() {
        let sample = request_example(r#"
            syntax = "proto2";
            message Request {
                required int32 limit = 1 [default = 20];
                optional string name = 2 [default = "untitled"];
                optional Request parent = 3;
                repeated Request children = 4;
            }
        "#);
        assert_eq!(sample["limit"], 20);
        assert_eq!(sample["name"], "untitled");
        let leaf = serde_json::json!({"limit": 20, "name": "untitled", "children": []});
        assert_eq!(sample["parent"], leaf);
        assert_eq!(sample["children"], serde_json::json!([leaf]));
    }

    fn service_file() -> FileDescriptorProto {
        FileDescriptorProto {
            name: Some("service.proto".into()),
            dependency: vec!["google/protobuf/empty.proto".into(), "reply.proto".into()],
            service: vec![ServiceDescriptorProto {
                name: Some("Example".into()),
                method: vec![MethodDescriptorProto {
                    name: Some("Get".into()),
                    input_type: Some(".google.protobuf.Empty".into()),
                    output_type: Some(".Reply".into()),
                    ..Default::default()
                }],
                ..Default::default()
            }],
            ..Default::default()
        }
    }

    #[test]
    fn grpc_reflection_uses_builtins_and_deduplicates_complete_batches() {
        let reply = FileDescriptorProto {
            name: Some("reply.proto".into()),
            message_type: vec![DescriptorProto {
                name: Some("Reply".into()),
                ..Default::default()
            }],
            ..Default::default()
        };
        let mut files = ReflectedFiles::default();
        let frames = [
            reflection_frame(vec![service_file()]),
            reflection_frame(vec![reply, service_file()]),
        ];
        assert!(files.add_batch(&frames).unwrap().is_empty());
        let pool = files.into_pool().unwrap();
        assert_eq!(pool.files().count(), 3);
        assert!(pool.get_message_by_name("google.protobuf.Empty").is_some());
    }

    #[test]
    fn grpc_reflection_reports_missing_rpc_types_without_retrying_forever() {
        let mut files = ReflectedFiles::default();
        let frame = reflection_frame(vec![service_file()]);
        let requests = files.add_batch(std::slice::from_ref(&frame)).unwrap();
        assert_eq!(requests, vec![encode_proto_string_field(3, "reply.proto")]);
        assert!(files.add_batch(&[frame]).unwrap().is_empty());
        let error = files.into_pool().unwrap_err();
        assert!(error.contains("reply.proto"), "{error}");
        assert!(error.contains("Reply"), "{error}");
    }
}
