//! HTTP / REST / GraphQL execution engine over `hyper` + timed `transport::connect_timed`.
//! Collects 5-stage microsecond `TimingWaterfall`, evaluates extractors & assertions,
//! runs Contract Drift detection against documented response schemas, and records SQLite history.

use std::{
    collections::BTreeMap,
    path::Path,
    time::{Duration, Instant},
};

use bytes::Bytes;
use http::{HeaderName, HeaderValue, Method, Request, Version};
use http_body_util::{BodyExt, Full};
use hyper_util::rt::{TokioExecutor, TokioIo};
use serde_json::Value;
use url::Url;

use crate::{
    engine::transport::{connect_timed_with_settings, resolve_effective_network},
    env::{
        ancestor_folders, find_env, interpolate, resolve_effective_headers_and_auth,
        resolve_endpoint_url, resolve_variables, sync_path_params_from_path,
    },
    model::{
        AiTelemetry, EndpointDoc, EnvNetworkConfig, ExecuteRequestOptions, GlobalSettings,
        HistoryEntry, HistoryReplayData, KvParam, ProjectData, ProtocolKind, TimingWaterfall,
        UnaryResult,
    },
    pipeline, schema, storage, workspace,
};

/// Returns a compact clone of `ep` suitable for history snapshots (strips static spec docs
/// and oversized binary payloads > 512 KB while preserving all request debug parameters).
pub(crate) fn sanitize_endpoint_for_history(ep: &EndpointDoc) -> EndpointDoc {
    let mut snap = ep.clone();
    snap.cases.clear();
    snap.body_schema_json.clear();
    snap.response_schemas.clear();
    snap.mcp_tools_snapshot.clear();
    if snap.body.len() > 524_288 {
        snap.body.clear();
    }
    snap
}

/// Executes a single HTTP/REST/GraphQL request using persisted global settings.
pub async fn execute_http(opts: ExecuteRequestOptions) -> Result<UnaryResult, String> {
    let settings = storage::load_global_settings();
    execute_http_with_settings(opts, &settings).await
}

/// Executes a single HTTP/REST/GraphQL request with explicit `GlobalSettings`.
pub async fn execute_http_with_settings(
    opts: ExecuteRequestOptions,
    settings: &GlobalSettings,
) -> Result<UnaryResult, String> {
    let project = load_or_default_project(&opts);
    let (vars, _) = resolve_variables(&project, &opts.env_id, &opts.extra_vars);
    let network = resolve_effective_network(
        find_env(&project, &opts.env_id).map(|e| &e.network),
        settings,
        30_000,
    );

    let mut url_str = resolve_endpoint_url(&opts.endpoint, &project, &opts.env_id, &vars);
    let (mut req_headers, extra_query) =
        resolve_effective_headers_and_auth(&opts.endpoint, &project, &vars);
    if settings.request.send_user_agent
        && !settings.request.default_user_agent.trim().is_empty()
        && !req_headers
            .iter()
            .any(|(k, _)| k.eq_ignore_ascii_case("user-agent"))
    {
        req_headers.push((
            "User-Agent".to_owned(),
            settings.request.default_user_agent.trim().to_owned(),
        ));
    }
    if settings.request.send_no_cache
        && !req_headers
            .iter()
            .any(|(k, _)| k.eq_ignore_ascii_case("cache-control"))
    {
        req_headers.push(("Cache-Control".to_owned(), "no-cache".to_owned()));
    }
    if !extra_query.is_empty() {
        let sep = if url_str.contains('?') { '&' } else { '?' };
        let joined: Vec<String> = extra_query
            .into_iter()
            .map(|(k, v)| format!("{k}={v}"))
            .collect();
        url_str = format!("{url_str}{sep}{}", joined.join("&"));
    }

    let method_str = if opts.endpoint.method.trim().is_empty() {
        "GET".to_owned()
    } else {
        opts.endpoint.method.trim().to_ascii_uppercase()
    };
    let body = super::body::encode(&opts.endpoint, &vars, &mut req_headers)?;
    let overall_start = Instant::now();
    let mut current_url = url_str.clone();
    let mut current_method = method_str.clone();
    let mut current_body = body.clone();
    let mut final_resp = None;

    let max_hops = if settings.request.follow_redirects {
        settings.request.max_redirects.min(20)
    } else {
        0
    };

    for hop in 0..=max_hops {
        let hop_res = send_single_http_hop(
            &current_method,
            &current_url,
            &req_headers,
            current_body.clone(),
            &network,
            settings,
        )
        .await?;

        let is_redirect = matches!(hop_res.status_code, 301 | 302 | 303 | 307 | 308);
        if is_redirect && hop < max_hops {
            if let Some(loc) = hop_res
                .headers
                .iter()
                .find(|h| h.key.eq_ignore_ascii_case("location"))
                .map(|h| h.value.clone())
            {
                let base = Url::parse(&current_url).map_err(|e| e.to_string())?;
                let next_url = base
                    .join(&loc)
                    .map(|u| u.to_string())
                    .unwrap_or(loc);
                if hop_res.status_code == 303
                    || ((hop_res.status_code == 301 || hop_res.status_code == 302)
                        && current_method == "POST")
                {
                    current_method = "GET".to_owned();
                    current_body = Bytes::new();
                    req_headers.retain(|(key, _)| !key.eq_ignore_ascii_case("content-type"));
                }
                current_url = next_url;
                continue;
            }
        }

        final_resp = Some(hop_res);
        break;
    }

    let mut result = final_resp.ok_or_else(|| "Redirect loop exceeded".to_owned())?;
    result.resolved_url = current_url.clone();
    result.timing.total_us = overall_start.elapsed().as_micros().max(1) as u64;

    // Pretty-print JSON body & run Contract Drift detection + Schema Inference
    if let Ok(json_val) = serde_json::from_str::<Value>(&result.body) {
        if let Ok(pretty) = serde_json::to_string_pretty(&json_val) {
            result.body = pretty;
        }
        let inferred = schema::infer_schema_from_json(&json_val);
        result.inferred_schema_json =
            serde_json::to_string_pretty(&inferred).unwrap_or_default();

        let status_key = result.status_code.to_string();
        if let Some(doc_schema) = opts.endpoint.response_schemas.get(&status_key) {
            result.contract_drift =
                schema::detect_contract_drift(&json_val, doc_schema, &project.schemas);
            let merged = schema::merge_inferred_into_schema(doc_schema, &json_val);
            result.merged_spec_schema_json =
                serde_json::to_string_pretty(&merged).unwrap_or_default();
        } else {
            result.merged_spec_schema_json = result.inferred_schema_json.clone();
        }
    }

    // Run declarative JSONPath/header extractors & persist runtime variables
    let extracted = pipeline::run_extractors(
        &opts.endpoint.pipeline.extract,
        result.status_code,
        &result.headers,
        &result.body,
    );
    if !extracted.is_empty() && !opts.project_id.is_empty() {
        let env_name = if opts.env_id.is_empty() {
            project.active_environment.clone()
        } else {
            opts.env_id.clone()
        };
        let _ = storage::with_storage(|db| {
            for (k, v) in &extracted {
                db.set_runtime_var(&opts.project_id, &env_name, k, v, &opts.endpoint.rel_path)?;
            }
            Ok(())
        });
    }
    result.extracted_vars = extracted;

    // Evaluate 3-tier assertions (Project -> Ancestor Folders -> Endpoint)
    let latency_ms = result.timing.total_us / 1000;
    let effective_assertions = crate::env::resolve_effective_assertions(&opts.endpoint, &project);
    result.assertions = pipeline::run_assertions(
        &effective_assertions,
        result.status_code,
        latency_ms,
        result.timing.ttfb_us / 1000,
        &result.headers,
        &result.body,
    );

    // Record execution history in SQLite
    let history_id = uuid::Uuid::new_v4().to_string();
    result.history_id = history_id.clone();
    let req_snap = serde_json::json!({
        "method": method_str,
        "url": current_url,
        "headers": req_headers,
        "body": match opts.endpoint.body_type.as_str() {
            "binary" | "form-data" | "formdata" | "msgpack" => format!("[{} · {} bytes]", opts.endpoint.body_type, body.len()),
            _ => String::from_utf8_lossy(&body).into_owned(),
        },
        "endpoint": sanitize_endpoint_for_history(&opts.endpoint),
    })
    .to_string();
    let mut saved_result = result.clone();
    if saved_result.body.chars().count() > 65536 {
        saved_result.body = saved_result.body.chars().take(65536).collect();
    }
    let resp_snap = serde_json::to_string(&saved_result).unwrap_or_else(|_| {
        serde_json::json!({
            "statusCode": result.status_code,
            "statusText": result.status_text,
            "timing": result.timing,
            "headers": result.headers,
            "body": saved_result.body,
        })
        .to_string()
    });
    let _ = storage::with_storage(|db| {
        db.record_history(&HistoryEntry {
            id: history_id,
            project_id: opts.project_id.clone(),
            asset_rel_path: opts.endpoint.rel_path.clone(),
            protocol: ProtocolKind::Http,
            method_or_rpc: method_str,
            target_url: current_url,
            env_name: opts.env_id.clone(),
            status_code: result.status_code,
            status_text: result.status_text.clone(),
            duration_ms: latency_ms as i64,
            ttft_ms: (result.timing.ttfb_us / 1000) as i64,
            request_json: req_snap,
            response_json: resp_snap,
            created_at: storage::now_ms(),
        })
    });

    Ok(result)
}

pub(crate) async fn send_single_http_hop(
    method_str: &str,
    url_str: &str,
    req_headers: &[(String, String)],
    body_bytes: Bytes,
    network: &EnvNetworkConfig,
    settings: &GlobalSettings,
) -> Result<UnaryResult, String> {
    let parsed = Url::parse(url_str).map_err(|e| format!("Invalid URL `{url_str}`: {e}"))?;
    let scheme = parsed.scheme();
    let use_tls = match scheme {
        "https" => true,
        "http" => false,
        other => return Err(format!("Unsupported HTTP scheme `{other}`")),
    };
    let host = parsed
        .host_str()
        .ok_or_else(|| format!("URL missing host: `{url_str}`"))?;
    let port = parsed.port_or_known_default().unwrap_or(if use_tls { 443 } else { 80 });

    let alpn = if use_tls {
        vec![b"h2".to_vec(), b"http/1.1".to_vec()]
    } else {
        Vec::new()
    };

    let connected = connect_timed_with_settings(host, port, use_tls, alpn, network, settings).await?;
    let mut timing = connected.timing;
    let remote_addr = connected.remote_addr;
    let tls_summary = connected.tls_summary;
    let alpn_h2 = connected.alpn_h2;

    let mut path_and_query = parsed.path().to_owned();
    if path_and_query.is_empty() {
        path_and_query = "/".to_owned();
    }
    if let Some(q) = parsed.query() {
        path_and_query.push('?');
        path_and_query.push_str(q);
    }

    let method =
        Method::from_bytes(method_str.as_bytes()).map_err(|e| format!("Invalid HTTP method: {e}"))?;
    let authority = if let Some(explicit_port) = parsed.port() {
        format!("{host}:{explicit_port}")
    } else {
        host.to_owned()
    };

    let mut builder = Request::builder().method(method);
    if alpn_h2 {
        builder = builder.uri(url_str);
    } else if method_str == "CONNECT" {
        builder = builder.uri(&authority);
    } else if method_str == "OPTIONS" && parsed.path() == "*" && parsed.query().is_none() {
        builder = builder.uri("*");
    } else {
        builder = builder.uri(&path_and_query);
    }

    let mut has_host = false;
    let mut has_ua = false;
    for (k, v) in req_headers {
        if k.eq_ignore_ascii_case("host") {
            has_host = true;
        }
        if k.eq_ignore_ascii_case("user-agent") {
            has_ua = true;
        }
        if let (Ok(hn), Ok(hv)) = (
            HeaderName::from_bytes(k.as_bytes()),
            HeaderValue::from_str(v),
        ) {
            builder = builder.header(hn, hv);
        }
    }
    if !has_host && !alpn_h2 {
        builder = builder.header("Host", &authority);
    }
    if !has_ua && settings.request.send_user_agent {
        let ua = settings.request.default_user_agent.trim();
        if !ua.is_empty() {
            builder = builder.header("User-Agent", ua);
        }
    }

    let req = builder
        .body(Full::new(body_bytes))
        .map_err(|e| format!("Failed to build HTTP request: {e}"))?;

    let timeout_ms = if network.timeout_ms == 0 {
        30_000
    } else {
        network.timeout_ms as u64
    };
    let timeout = Duration::from_millis(timeout_ms);

    let io = TokioIo::new(connected.stream);
    let ttfb_start = Instant::now();
    let resp = if alpn_h2 {
        let (mut sender, conn) = hyper::client::conn::http2::handshake(TokioExecutor::new(), io)
            .await
            .map_err(|e| format!("HTTP/2 handshake failed: {e}"))?;
        tokio::spawn(async move {
            let _ = conn.await;
        });
        tokio::time::timeout(timeout, sender.send_request(req))
            .await
            .map_err(|_| format!("HTTP/2 request timed out after {timeout_ms}ms"))?
            .map_err(|e| format!("HTTP/2 request failed: {e}"))?
    } else {
        let (mut sender, conn) = hyper::client::conn::http1::handshake(io)
            .await
            .map_err(|e| format!("HTTP/1.1 handshake failed: {e}"))?;
        tokio::spawn(async move {
            let _ = conn.await;
        });
        tokio::time::timeout(timeout, sender.send_request(req))
            .await
            .map_err(|_| format!("HTTP request timed out after {timeout_ms}ms"))?
            .map_err(|e| format!("HTTP request failed: {e}"))?
    };

    timing.ttfb_us = ttfb_start.elapsed().as_micros().max(1) as u64;

    let status_code = resp.status().as_u16() as i32;
    let status_text = resp
        .status()
        .canonical_reason()
        .unwrap_or("")
        .to_owned();
    let http_version = match resp.version() {
        Version::HTTP_10 => "HTTP/1.0",
        Version::HTTP_11 => "HTTP/1.1",
        Version::HTTP_2 => "HTTP/2",
        Version::HTTP_3 => "HTTP/3",
        _ => "HTTP",
    }
    .to_owned();

    let headers: Vec<KvParam> = resp
        .headers()
        .iter()
        .map(|(k, v)| KvParam::simple(k.to_string(), v.to_str().unwrap_or("").to_owned()))
        .collect();

    let dl_start = Instant::now();
    let collected = tokio::time::timeout(timeout, resp.into_body().collect())
        .await
        .map_err(|_| "Response body download timed out".to_owned())?
        .map_err(|e| format!("Failed to read response body: {e}"))?;
    timing.download_us = dl_start.elapsed().as_micros().max(1) as u64;

    let trailers: Vec<KvParam> = collected
        .trailers()
        .map(|tr| {
            tr.iter()
                .map(|(k, v)| KvParam::simple(k.to_string(), v.to_str().unwrap_or("").to_owned()))
                .collect()
        })
        .unwrap_or_default();

    let bytes = collected.to_bytes();
    let size_bytes = bytes.len() as u64;
    let body = String::from_utf8_lossy(&bytes).into_owned();

    Ok(UnaryResult {
        protocol: ProtocolKind::Http,
        resolved_url: url_str.to_owned(),
        status_code,
        status_text,
        http_version,
        remote_addr,
        tls_summary,
        timing: TimingWaterfall {
            dns_us: timing.dns_us,
            tcp_us: timing.tcp_us,
            tls_us: timing.tls_us,
            ttfb_us: timing.ttfb_us,
            download_us: timing.download_us,
            total_us: timing.dns_us
                + timing.tcp_us
                + timing.tls_us
                + timing.ttfb_us
                + timing.download_us,
        },
        headers,
        trailers,
        body,
        size_bytes,
        ..UnaryResult::default()
    })
}

/// Fetches a remote text specification (OpenAPI JSON/YAML, Postman/Apifox JSON, cURL, etc.)
/// over HTTP/HTTPS using persisted Global Proxy, Custom CA / mTLS certificates, and redirects,
/// without recording a debugging `HistoryEntry` in SQLite.
pub async fn fetch_remote_text(
    url_str: &str,
    extra_headers: &[KvParam],
    insecure_tls: bool,
) -> Result<String, String> {
    let settings = storage::load_global_settings();
    fetch_remote_text_with_settings(url_str, extra_headers, insecure_tls, &settings).await
}

/// Fetches remote text content with explicit `GlobalSettings` (also used in tests).
pub async fn fetch_remote_text_with_settings(
    url_str: &str,
    extra_headers: &[KvParam],
    insecure_tls: bool,
    settings: &GlobalSettings,
) -> Result<String, String> {
    let en = if settings.language.trim().is_empty() {
        crate::i18n::is_english()
    } else {
        settings.language.trim().to_ascii_lowercase().starts_with("en")
    };
    let trimmed = url_str.trim();
    if trimmed.is_empty() {
        return Err(if en {
            "Please enter a URL to import".to_owned()
        } else {
            "请输入要导入的 URL 地址".to_owned()
        });
    }
    let parsed = Url::parse(trimmed).map_err(|e| {
        if en {
            format!("Invalid URL format: {e}")
        } else {
            format!("URL 格式无效: {e}")
        }
    })?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(if en {
            format!(
                "Only http:// and https:// URLs are supported, got `{}`",
                parsed.scheme()
            )
        } else {
            format!("仅支持 http:// 或 https:// 协议，当前为 `{}`", parsed.scheme())
        });
    }

    let mut network = resolve_effective_network(None, settings, 30_000);
    if insecure_tls {
        network.insecure_tls = true;
    }

    let mut req_headers: Vec<(String, String)> = extra_headers
        .iter()
        .filter(|h| h.enabled && !h.key.trim().is_empty())
        .map(|h| (h.key.trim().to_owned(), h.value.clone()))
        .collect();
    if !req_headers
        .iter()
        .any(|(k, _)| k.eq_ignore_ascii_case("accept"))
    {
        req_headers.push((
            "Accept".to_owned(),
            "application/json, application/yaml, text/yaml, text/plain, */*".to_owned(),
        ));
    }
    if !req_headers
        .iter()
        .any(|(k, _)| k.eq_ignore_ascii_case("user-agent"))
    {
        let ua = if settings.request.default_user_agent.trim().is_empty() {
            "Wiredeck/0.1.5"
        } else {
            settings.request.default_user_agent.trim()
        };
        req_headers.push(("User-Agent".to_owned(), ua.to_owned()));
    }

    let max_hops = if settings.request.follow_redirects {
        settings.request.max_redirects.max(5).min(20)
    } else {
        0
    };
    let mut current_url = trimmed.to_owned();
    let mut final_resp = None;
    for hop in 0..=max_hops {
        let hop_res = send_single_http_hop(
            "GET",
            &current_url,
            &req_headers,
            Bytes::new(),
            &network,
            settings,
        )
        .await?;
        let is_redirect = matches!(hop_res.status_code, 301 | 302 | 303 | 307 | 308);
        if is_redirect && hop < max_hops {
            if let Some(loc) = hop_res
                .headers
                .iter()
                .find(|h| h.key.eq_ignore_ascii_case("location"))
                .map(|h| h.value.clone())
            {
                let base = Url::parse(&current_url).map_err(|e| e.to_string())?;
                current_url = base
                    .join(&loc)
                    .map(|u| u.to_string())
                    .unwrap_or(loc);
                continue;
            }
        }
        final_resp = Some(hop_res);
        break;
    }

    let resp = final_resp.ok_or_else(|| {
        if en {
            "Too many redirects".to_owned()
        } else {
            "重定向次数过多".to_owned()
        }
    })?;
    if !(200..300).contains(&resp.status_code) {
        return Err(if en {
            format!(
                "Remote URL returned HTTP {} {}",
                resp.status_code, resp.status_text
            )
        } else {
            format!(
                "远程地址返回 HTTP {} {}",
                resp.status_code, resp.status_text
            )
        });
    }
    if resp.body.trim().is_empty() {
        return Err(if en {
            "Remote URL returned empty content".to_owned()
        } else {
            "远程地址返回了空内容".to_owned()
        });
    }
    Ok(resp.body)
}

/// Loads the project from disk if `project_root` is provided, otherwise builds a minimal Scratchpad project.
pub fn load_or_default_project(opts: &ExecuteRequestOptions) -> ProjectData {
    if !opts.project_root.is_empty() {
        let env_opt = if opts.env_id.is_empty() {
            None
        } else {
            Some(opts.env_id.as_str())
        };
        if let Ok(p) = workspace::load_project(Path::new(&opts.project_root), env_opt) {
            return p;
        }
    }
    ProjectData {
        id: opts.project_id.clone(),
        name: "Scratchpad".to_owned(),
        active_environment: opts.env_id.clone(),
        runtime_vars: BTreeMap::new(),
        ..ProjectData::default()
    }
}

/// Reconstructs full request parameters and recorded response state for replaying a `HistoryEntry`
/// (supports both rich snapshots with embedded `"endpoint"` / `UnaryResult` and legacy history rows).
pub fn reconstruct_history_replay(
    project: &ProjectData,
    active_env_id: &str,
    entry: &HistoryEntry,
) -> HistoryReplayData {
    let base_ep = if !entry.asset_rel_path.is_empty() {
        project
            .endpoints
            .iter()
            .find(|e| e.rel_path == entry.asset_rel_path)
    } else {
        None
    };

    let req_val = serde_json::from_str::<Value>(&entry.request_json).ok();
    let endpoint = reconstruct_history_endpoint(project, active_env_id, entry, base_ep, req_val.as_ref());

    let (unary_result, ai_telemetry) = match entry.protocol {
        ProtocolKind::Http | ProtocolKind::Grpc => (
            reconstruct_history_unary(project, entry, &endpoint),
            None,
        ),
        ProtocolKind::Aisse => (None, reconstruct_history_ai_telemetry(entry)),
        ProtocolKind::Ws | ProtocolKind::Mcp => (None, None),
    };

    HistoryReplayData {
        endpoint,
        unary_result,
        ai_telemetry,
    }
}

fn reconstruct_history_endpoint(
    project: &ProjectData,
    active_env_id: &str,
    entry: &HistoryEntry,
    base_ep: Option<&EndpointDoc>,
    req_val: Option<&Value>,
) -> EndpointDoc {
    // Branch A: Rich snapshot containing an embedded `EndpointDoc`
    if let Some(ep_val) = req_val.and_then(|v| v.get("endpoint")).filter(|v| v.is_object()) {
        if let Ok(snap_ep) = serde_json::from_value::<EndpointDoc>(ep_val.clone()) {
            let body_was_oversized_placeholder = snap_ep.body.is_empty()
                && req_val
                    .and_then(|v| v.get("body"))
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.is_empty());
            if let Some(disk_ep) = base_ep {
                let mut ep = disk_ep.clone();
                ep.method = snap_ep.method;
                ep.service = snap_ep.service;
                ep.path = snap_ep.path;
                ep.auth = snap_ep.auth;
                ep.headers = snap_ep.headers;
                ep.path_params = snap_ep.path_params;
                ep.query = snap_ep.query;
                ep.body_type = snap_ep.body_type;
                if !body_was_oversized_placeholder {
                    ep.body = snap_ep.body;
                }
                ep.pipeline = snap_ep.pipeline;
                ep.ai_adapter = snap_ep.ai_adapter;
                ep.ai_mcp_mounts = snap_ep.ai_mcp_mounts;
                ep.grpc_schema_mode = snap_ep.grpc_schema_mode;
                ep.grpc_proto_file = snap_ep.grpc_proto_file;
                ep.grpc_service = snap_ep.grpc_service;
                ep.grpc_method = snap_ep.grpc_method;
                ep.grpc_call_type = snap_ep.grpc_call_type;
                if matches!(ep.kind, ProtocolKind::Http | ProtocolKind::Ws) {
                    sync_path_params_from_path(&ep.path, &mut ep.path_params);
                }
                return ep;
            }
            let mut ep = snap_ep;
            ep.rel_path.clear();
            if ep.name.trim().is_empty() {
                ep.name = format!("{} History", entry.method_or_rpc);
            }
            if matches!(ep.kind, ProtocolKind::Http | ProtocolKind::Ws) {
                sync_path_params_from_path(&ep.path, &mut ep.path_params);
            }
            return ep;
        }
    }

    // Branch B: Legacy history record (reconstruct from URL, headers, body, and spec template)
    let mut ep = base_ep.cloned().unwrap_or_else(|| EndpointDoc {
        kind: entry.protocol,
        name: format!("{} History", entry.method_or_rpc),
        ..EndpointDoc::default()
    });

    match entry.protocol {
        ProtocolKind::Http => {
            let method = req_val
                .and_then(|v| v.get("method"))
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(entry.method_or_rpc.as_str());
            if !method.trim().is_empty() {
                ep.method = method.trim().to_owned();
            }

            let url_str = req_val
                .and_then(|v| v.get("url"))
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(entry.target_url.as_str());

            let hist_env = if !entry.env_name.trim().is_empty() {
                entry.env_name.as_str()
            } else {
                active_env_id
            };
            let (vars, _) = resolve_variables(project, hist_env, &BTreeMap::new());

            if let Ok(parsed_url) = Url::parse(url_str) {
                let sent_pairs: Vec<(String, String)> = parsed_url
                    .query_pairs()
                    .map(|(k, v)| (k.into_owned(), v.into_owned()))
                    .collect();

                if base_ep.is_some() {
                    // Collect unchanged inherited query params (project + ancestor folders)
                    let mut inherited_query: Vec<(String, String)> = Vec::new();
                    for q in &project.query {
                        if q.enabled && !q.key.trim().is_empty() {
                            inherited_query.push((q.key.trim().to_owned(), interpolate(&q.value, &vars)));
                        }
                    }
                    let mut ancestors = ancestor_folders(&ep.folder_path, &project.folders);
                    ancestors.reverse();
                    for f in ancestors {
                        for q in &f.query {
                            if q.enabled && !q.key.trim().is_empty() {
                                inherited_query
                                    .push((q.key.trim().to_owned(), interpolate(&q.value, &vars)));
                            }
                        }
                    }

                    // Restore Query parameters into `ep.query` while keeping spec metadata
                    let mut used = vec![false; sent_pairs.len()];
                    for row in &mut ep.query {
                        let key = row.key.trim();
                        if key.is_empty() {
                            continue;
                        }
                        if let Some(idx) = sent_pairs
                            .iter()
                            .enumerate()
                            .position(|(i, (sk, _))| !used[i] && sk == key)
                        {
                            used[idx] = true;
                            row.value = sent_pairs[idx].1.clone();
                            row.enabled = true;
                        } else {
                            row.enabled = false;
                        }
                    }
                    let api_key_query_name = if ep.auth.auth_type.eq_ignore_ascii_case("apikey")
                        && ep.auth.api_key_in.eq_ignore_ascii_case("query")
                    {
                        Some(ep.auth.api_key_name.trim())
                    } else {
                        None
                    };
                    for (idx, (k, v)) in sent_pairs.iter().enumerate() {
                        if used[idx] || k.trim().is_empty() {
                            continue;
                        }
                        if api_key_query_name.is_some_and(|ak| !ak.is_empty() && ak == k) {
                            continue;
                        }
                        if inherited_query.iter().any(|(ik, iv)| ik == k && iv == v) {
                            continue;
                        }
                        ep.query.push(KvParam::simple(k.clone(), v.clone()));
                    }

                    // Restore Path parameters by matching route template segments against actual URL path
                    sync_path_params_from_path(&ep.path, &mut ep.path_params);
                    if !ep.path_params.is_empty() {
                        let mut tmpl_ep = ep.clone();
                        tmpl_ep.path_params.clear();
                        tmpl_ep.query.clear();
                        let resolved_tmpl = resolve_endpoint_url(&tmpl_ep, project, hist_env, &vars);
                        let tmpl_path = Url::parse(&resolved_tmpl)
                            .map(|u| u.path().to_owned())
                            .unwrap_or_else(|_| {
                                ep.path
                                    .split(['?', '#'])
                                    .next()
                                    .unwrap_or("")
                                    .to_owned()
                            });
                        let tmpl_segs: Vec<&str> =
                            tmpl_path.split('/').filter(|s| !s.is_empty()).collect();
                        let actual_segs: Vec<&str> = parsed_url
                            .path()
                            .split('/')
                            .filter(|s| !s.is_empty())
                            .collect();
                        if !tmpl_segs.is_empty() && actual_segs.len() >= tmpl_segs.len() {
                            let offset = actual_segs.len() - tmpl_segs.len();
                            for (i, tseg) in tmpl_segs.iter().enumerate() {
                                let decoded_tseg =
                                    percent_encoding::percent_decode_str(tseg).decode_utf8_lossy();
                                let param_key = if decoded_tseg.starts_with('{')
                                    && decoded_tseg.ends_with('}')
                                    && !decoded_tseg.starts_with("{{")
                                {
                                    Some(decoded_tseg[1..decoded_tseg.len() - 1].trim())
                                } else {
                                    decoded_tseg.strip_prefix(':')
                                };
                                if let Some(key) = param_key.filter(|k| !k.is_empty()) {
                                    let decoded = percent_encoding::percent_decode_str(
                                        actual_segs[offset + i],
                                    )
                                    .decode_utf8_lossy()
                                    .into_owned();
                                    if let Some(p) =
                                        ep.path_params.iter_mut().find(|p| p.key.trim() == key)
                                    {
                                        p.value = decoded;
                                        p.enabled = true;
                                    }
                                }
                            }
                        }
                    }
                } else {
                    // Scratchpad / deleted endpoint: split query out of URL into `ep.query`
                    ep.path = url_str
                        .split('?')
                        .next()
                        .unwrap_or(url_str)
                        .to_owned();
                    ep.query = sent_pairs
                        .into_iter()
                        .map(|(k, v)| KvParam::simple(k, v))
                        .collect();
                    sync_path_params_from_path(&ep.path, &mut ep.path_params);
                }
            } else if base_ep.is_none() {
                ep.path = url_str.to_owned();
            }

            // Restore Body
            if let Some(raw_body) = req_val.and_then(|v| v.get("body")).and_then(Value::as_str) {
                let is_placeholder = raw_body.starts_with('[') && raw_body.ends_with(" bytes]");
                if !is_placeholder {
                    if !raw_body.is_empty() {
                        if ep.body_type.is_empty() || ep.body_type == "none" {
                            let trimmed = raw_body.trim_start();
                            ep.body_type = if trimmed.starts_with('{') || trimmed.starts_with('[') {
                                "json".to_owned()
                            } else {
                                "text".to_owned()
                            };
                        }
                        ep.body = raw_body.to_owned();
                    } else if base_ep.is_some()
                        && matches!(
                            ep.method.to_ascii_uppercase().as_str(),
                            "POST" | "PUT" | "PATCH" | "DELETE" | "QUERY"
                        )
                    {
                        ep.body.clear();
                    }
                }
            }

            // Restore custom Headers
            if let Some(hdr_arr) = req_val.and_then(|v| v.get("headers")).and_then(Value::as_array)
            {
                let mut inherited_headers: Vec<(String, String)> = Vec::new();
                for h in &project.headers {
                    if h.enabled && !h.key.trim().is_empty() {
                        inherited_headers.push((
                            h.key.trim().to_ascii_lowercase(),
                            interpolate(&h.value, &vars),
                        ));
                    }
                }
                let mut ancestors = ancestor_folders(&ep.folder_path, &project.folders);
                ancestors.reverse();
                for f in ancestors {
                    for h in &f.headers {
                        if h.enabled && !h.key.trim().is_empty() {
                            inherited_headers.push((
                                h.key.trim().to_ascii_lowercase(),
                                interpolate(&h.value, &vars),
                            ));
                        }
                    }
                }

                for item in hdr_arr {
                    let Some(pair) = item.as_array() else { continue };
                    let (Some(k), Some(v)) = (
                        pair.first().and_then(Value::as_str),
                        pair.get(1).and_then(Value::as_str),
                    ) else {
                        continue;
                    };
                    let key_trimmed = k.trim();
                    if key_trimmed.is_empty() {
                        continue;
                    }
                    let lower = key_trimmed.to_ascii_lowercase();
                    if let Some(existing) = ep
                        .headers
                        .iter_mut()
                        .find(|h| h.key.trim().eq_ignore_ascii_case(key_trimmed))
                    {
                        existing.value = v.to_owned();
                        existing.enabled = true;
                        continue;
                    }
                    if matches!(
                        lower.as_str(),
                        "host" | "content-length" | "content-type" | "authorization" | "user-agent"
                    ) || (lower == "accept" && v.trim() == "*/*")
                    {
                        continue;
                    }
                    if inherited_headers
                        .iter()
                        .any(|(ik, iv)| ik == &lower && iv == v)
                    {
                        continue;
                    }
                    ep.headers.push(KvParam::simple(key_trimmed, v));
                }
            }
        }
        ProtocolKind::Grpc => {
            if let Some((svc, method)) = entry.method_or_rpc.split_once('/') {
                if ep.grpc_service.is_empty() {
                    ep.grpc_service = svc.to_owned();
                }
                if ep.grpc_method.is_empty() {
                    ep.grpc_method = method.to_owned();
                }
            }
            if base_ep.is_none() {
                if ep.path.is_empty() && !entry.target_url.trim().is_empty() {
                    let raw = entry.target_url.trim();
                    ep.path = match Url::parse(raw) {
                        Ok(u) if u.host_str().is_some() => {
                            let host = u.host_str().unwrap_or("");
                            if u.scheme() == "https" {
                                let port = u.port_or_known_default().unwrap_or(443);
                                format!("https://{host}:{port}")
                            } else {
                                let port = u.port_or_known_default().unwrap_or(50051);
                                format!("{host}:{port}")
                            }
                        }
                        _ => raw.to_owned(),
                    };
                }
                if ep.grpc_schema_mode.is_empty() && ep.grpc_proto_file.is_empty() {
                    ep.grpc_schema_mode = "reflection".to_owned();
                }
            }
            if let Some(b) = req_val.and_then(|v| v.get("body")).and_then(Value::as_str) {
                ep.body = b.to_owned();
            } else if !entry.request_json.trim().is_empty() {
                ep.body = entry.request_json.clone();
            }
        }
        ProtocolKind::Aisse => {
            if let Some(b) = req_val.and_then(|v| v.get("body")).and_then(Value::as_str) {
                ep.body = b.to_owned();
            } else if !entry.request_json.trim().is_empty() {
                ep.body = entry.request_json.clone();
            }
            if base_ep.is_none() {
                ep.path = entry.target_url.clone();
                if !entry.method_or_rpc.trim().is_empty() {
                    ep.method = entry.method_or_rpc.clone();
                }
            }
        }
        ProtocolKind::Ws | ProtocolKind::Mcp => {
            if base_ep.is_none() {
                ep.path = entry.target_url.clone();
            }
        }
    }

    ep
}

fn reconstruct_history_unary(
    project: &ProjectData,
    entry: &HistoryEntry,
    endpoint: &EndpointDoc,
) -> Option<UnaryResult> {
    let parsed = serde_json::from_str::<Value>(&entry.response_json).ok();
    let mut res = match parsed {
        Some(Value::Object(ref map))
            if map.contains_key("status_code")
                || map.contains_key("statusCode")
                || map.contains_key("timing")
                || map.contains_key("resolved_url") =>
        {
            let mut u = serde_json::from_value::<UnaryResult>(Value::Object(map.clone()))
                .unwrap_or_default();
            if u.status_code == 0 {
                if let Some(code) = map.get("statusCode").and_then(Value::as_i64) {
                    u.status_code = code as i32;
                } else {
                    u.status_code = entry.status_code;
                }
            }
            if u.status_text.is_empty() {
                u.status_text = map
                    .get("statusText")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned)
                    .unwrap_or_else(|| entry.status_text.clone());
            }
            if u.resolved_url.is_empty() {
                u.resolved_url = map
                    .get("resolvedUrl")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned)
                    .unwrap_or_else(|| entry.target_url.clone());
            }
            if u.http_version.is_empty() {
                if let Some(hv) = map.get("httpVersion").and_then(Value::as_str) {
                    u.http_version = hv.to_owned();
                }
            }
            if u.remote_addr.is_empty() {
                if let Some(ra) = map.get("remoteAddr").and_then(Value::as_str) {
                    u.remote_addr = ra.to_owned();
                }
            }
            if u.tls_summary.is_empty() {
                if let Some(ts) = map.get("tlsSummary").and_then(Value::as_str) {
                    u.tls_summary = ts.to_owned();
                }
            }
            if u.size_bytes == 0 {
                if let Some(sb) = map.get("sizeBytes").and_then(Value::as_u64) {
                    u.size_bytes = sb;
                }
            }
            u
        }
        _ => UnaryResult {
            history_id: entry.id.clone(),
            protocol: entry.protocol,
            resolved_url: entry.target_url.clone(),
            status_code: entry.status_code,
            status_text: entry.status_text.clone(),
            http_version: if entry.protocol == ProtocolKind::Grpc {
                "HTTP/2 (gRPC)".to_owned()
            } else {
                "HTTP/1.1".to_owned()
            },
            body: entry.response_json.clone(),
            size_bytes: entry.response_json.len() as u64,
            ..UnaryResult::default()
        },
    };

    if res.history_id.is_empty() {
        res.history_id = entry.id.clone();
    }
    res.protocol = entry.protocol;
    if res.resolved_url.is_empty() {
        res.resolved_url = entry.target_url.clone();
    }
    if res.status_text.is_empty() {
        res.status_text = entry.status_text.clone();
    }
    if res.http_version.is_empty() {
        res.http_version = if entry.protocol == ProtocolKind::Grpc {
            "HTTP/2 (gRPC)".to_owned()
        } else {
            "HTTP/1.1".to_owned()
        };
    }
    if res.size_bytes == 0 && !res.body.is_empty() {
        res.size_bytes = res.body.len() as u64;
    }
    if res.timing.total_us == 0 && entry.duration_ms > 0 {
        res.timing.total_us = (entry.duration_ms as u64) * 1000;
    }
    if res.timing.ttfb_us == 0 && entry.ttft_ms > 0 {
        res.timing.ttfb_us = (entry.ttft_ms as u64) * 1000;
    }

    if entry.protocol == ProtocolKind::Http && res.inferred_schema_json.is_empty() {
        if let Ok(json_val) = serde_json::from_str::<Value>(&res.body) {
            if let Ok(pretty) = serde_json::to_string_pretty(&json_val) {
                res.body = pretty;
            }
            let inferred = schema::infer_schema_from_json(&json_val);
            res.inferred_schema_json =
                serde_json::to_string_pretty(&inferred).unwrap_or_default();
            let status_key = res.status_code.to_string();
            if let Some(doc_schema) = endpoint.response_schemas.get(&status_key) {
                res.contract_drift =
                    schema::detect_contract_drift(&json_val, doc_schema, &project.schemas);
                let merged = schema::merge_inferred_into_schema(doc_schema, &json_val);
                res.merged_spec_schema_json =
                    serde_json::to_string_pretty(&merged).unwrap_or_default();
            } else {
                res.merged_spec_schema_json = res.inferred_schema_json.clone();
            }
        }
    }

    Some(res)
}

fn reconstruct_history_ai_telemetry(entry: &HistoryEntry) -> Option<AiTelemetry> {
    if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(&entry.response_json) {
        if let Some(tel_val) = map.get("telemetry") {
            if let Ok(tel) = serde_json::from_value::<AiTelemetry>(tel_val.clone()) {
                return Some(tel);
            }
        }
        if let Some(body) = map.get("body").and_then(Value::as_str) {
            return Some(AiTelemetry {
                ttft_ms: entry.ttft_ms.max(0) as u64,
                elapsed_ms: entry.duration_ms.max(0) as u64,
                content_text: body.to_owned(),
                ..AiTelemetry::default()
            });
        }
    }
    Some(AiTelemetry {
        ttft_ms: entry.ttft_ms.max(0) as u64,
        elapsed_ms: entry.duration_ms.max(0) as u64,
        content_text: entry.response_json.clone(),
        ..AiTelemetry::default()
    })
}
