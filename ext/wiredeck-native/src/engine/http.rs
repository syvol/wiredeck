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
        find_env, resolve_effective_headers_and_auth, resolve_endpoint_url,
        resolve_variables,
    },
    model::{
        EnvNetworkConfig, ExecuteRequestOptions, GlobalSettings, HistoryEntry, KvParam,
        ProjectData, ProtocolKind, TimingWaterfall, UnaryResult,
    },
    pipeline, schema, storage, workspace,
};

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
    })
    .to_string();
    let resp_snap = serde_json::json!({
        "statusCode": result.status_code,
        "statusText": result.status_text,
        "timing": result.timing,
        "headers": result.headers,
        "body": result.body.chars().take(65536).collect::<String>(),
    })
    .to_string();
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

async fn send_single_http_hop(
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
            "Wiredeck/0.1.1"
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
