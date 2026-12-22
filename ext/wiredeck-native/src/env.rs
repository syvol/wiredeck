//! 4-layer variable resolution, multi-service URL resolution, folder inheritance,
//! and template interpolation (`{{var}}` + dynamic `{{$...}}` functions).

use std::{
    collections::{BTreeMap, HashMap},
    time::{SystemTime, UNIX_EPOCH},
};

use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use regex::Regex;
use sha2::{Digest, Sha256};

use crate::model::{
    AssertionRule, AuthConfig, EndpointDoc, EnvironmentDoc, FolderDoc, KvParam, ProjectData,
    ResolvedVariable,
};

/// Merges variables across layers:
/// `globals < environment < .env.local secrets < runtime_vars < extra_vars`.
pub fn resolve_variables(
    project: &ProjectData,
    env_id: &str,
    extra_vars: &BTreeMap<String, String>,
) -> (BTreeMap<String, String>, Vec<ResolvedVariable>) {
    let mut map: BTreeMap<String, (String, &'static str, bool)> = BTreeMap::new();

    for (k, v) in &project.globals {
        map.insert(k.clone(), (v.clone(), "global", false));
    }

    if let Some(env) = find_env(project, env_id) {
        for (k, v) in &env.variables {
            map.insert(k.clone(), (v.clone(), "environment", false));
        }
    }

    for (k, v) in &project.local_secrets {
        map.insert(k.clone(), (v.clone(), "secret", true));
    }

    for (k, v) in &project.runtime_vars {
        map.insert(k.clone(), (v.clone(), "runtime", false));
    }

    for (k, v) in extra_vars {
        map.insert(k.clone(), (v.clone(), "case", false));
    }

    let mut flat = BTreeMap::new();
    let mut list = Vec::with_capacity(map.len());
    for (k, (v, source, secret)) in map {
        flat.insert(k.clone(), v.clone());
        list.push(ResolvedVariable {
            key: k,
            value: v,
            source: source.to_owned(),
            secret,
        });
    }
    (flat, list)
}

/// Finds the active environment by ID, falling back to project default or first env.
pub fn find_env<'a>(project: &'a ProjectData, env_id: &str) -> Option<&'a EnvironmentDoc> {
    if !env_id.is_empty() {
        if let Some(found) = project.environments.iter().find(|e| e.id == env_id) {
            return Some(found);
        }
    }
    if !project.active_environment.is_empty() {
        if let Some(found) = project
            .environments
            .iter()
            .find(|e| e.id == project.active_environment)
        {
            return Some(found);
        }
    }
    if !project.default_environment.is_empty() {
        if let Some(found) = project
            .environments
            .iter()
            .find(|e| e.id == project.default_environment)
        {
            return Some(found);
        }
    }
    project.environments.first()
}

/// Standard RFC 2104 HMAC-SHA256 over `sha2::Sha256` (zero extra digest crate mismatch).
pub fn hmac_sha256_hex(message: &[u8], key: &[u8]) -> String {
    const BLOCK: usize = 64;
    let mut key_block = [0u8; BLOCK];
    if key.len() > BLOCK {
        let digest = Sha256::digest(key);
        key_block[..digest.len()].copy_from_slice(&digest);
    } else {
        key_block[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; BLOCK];
    let mut opad = [0x5cu8; BLOCK];
    for i in 0..BLOCK {
        ipad[i] ^= key_block[i];
        opad[i] ^= key_block[i];
    }
    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(message);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_hash);
    hex_lower(&outer.finalize())
}

fn hex_lower(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut s, "{b:02x}");
    }
    s
}

/// Evaluates built-in dynamic template functions (`$uuid`, `$timestamp`, `$hmacSha256`, ...).
fn eval_dynamic_fn(expr: &str, vars: &BTreeMap<String, String>) -> Option<String> {
    let trimmed = expr.trim();
    if trimmed == "$uuid" {
        return Some(uuid::Uuid::new_v4().to_string());
    }
    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    if trimmed == "$timestamp" {
        return Some(now_secs.to_string());
    }
    if trimmed == "$timestampMs" {
        return Some(now_ms.to_string());
    }
    if trimmed == "$isoTimestamp" {
        return Some(format_unix_iso8601(now_secs));
    }
    if trimmed == "$randomEmail" {
        let id = uuid::Uuid::new_v4().simple().to_string();
        return Some(format!("user_{}@wiredeck.test", &id[..8]));
    }
    if let Some(args) = trimmed
        .strip_prefix("$randomInt(")
        .and_then(|s| s.strip_suffix(')'))
    {
        let parts: Vec<&str> = args.split(',').map(str::trim).collect();
        let min: i64 = parts.first().and_then(|s| s.parse().ok()).unwrap_or(0);
        let max: i64 = parts.get(1).and_then(|s| s.parse().ok()).unwrap_or(1000);
        let span = (max.saturating_sub(min)).max(1) as u128;
        let seed = uuid::Uuid::new_v4().as_u128();
        return Some((min + (seed % span) as i64).to_string());
    }
    if let Some(arg) = trimmed
        .strip_prefix("$base64(")
        .and_then(|s| s.strip_suffix(')'))
    {
        let resolved = resolve_fn_arg(arg, vars);
        return Some(BASE64.encode(resolved.as_bytes()));
    }
    if let Some(arg) = trimmed
        .strip_prefix("$sha256(")
        .and_then(|s| s.strip_suffix(')'))
    {
        let resolved = resolve_fn_arg(arg, vars);
        return Some(hex_lower(&Sha256::digest(resolved.as_bytes())));
    }
    if let Some(args) = trimmed
        .strip_prefix("$hmacSha256(")
        .and_then(|s| s.strip_suffix(')'))
    {
        let mut split = args.splitn(2, ',');
        let msg = resolve_fn_arg(split.next().unwrap_or(""), vars);
        let key = resolve_fn_arg(split.next().unwrap_or(""), vars);
        return Some(hmac_sha256_hex(msg.as_bytes(), key.as_bytes()));
    }
    None
}

fn resolve_fn_arg(raw: &str, vars: &BTreeMap<String, String>) -> String {
    let t = raw.trim();
    if (t.starts_with('"') && t.ends_with('"')) || (t.starts_with('\'') && t.ends_with('\'')) {
        return t[1..t.len().saturating_sub(1)].to_owned();
    }
    if let Some(val) = vars.get(t) {
        return val.clone();
    }
    t.to_owned()
}

fn format_unix_iso8601(secs: u64) -> String {
    // Civil date conversion from Unix epoch seconds (Howard Hinnant algorithm).
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hour = rem / 3600;
    let minute = (rem % 3600) / 60;
    let second = rem % 60;
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}Z")
}

/// Interpolates `{{var}}` and dynamic `{{$fn(...)}}` placeholders in `input`.
pub fn interpolate(input: &str, vars: &BTreeMap<String, String>) -> String {
    if !input.contains("{{") {
        return input.to_owned();
    }
    let re = Regex::new(r"\{\{\s*([^}]+?)\s*\}\}").expect("valid template regex");
    re.replace_all(input, |caps: &regex::Captures<'_>| {
        let token = caps.get(1).map(|m| m.as_str().trim()).unwrap_or("");
        if token.starts_with('$') {
            if let Some(val) = eval_dynamic_fn(token, vars) {
                return val;
            }
        }
        if let Some(val) = vars.get(token) {
            return val.clone();
        }
        caps.get(0).map(|m| m.as_str()).unwrap_or("").to_owned()
    })
    .into_owned()
}

/// Finds unresolved `{{var}}` placeholders for editor warning/error decorations.
pub fn find_unresolved_vars(input: &str, vars: &BTreeMap<String, String>) -> Vec<String> {
    if !input.contains("{{") {
        return Vec::new();
    }
    let re = Regex::new(r"\{\{\s*([^}]+?)\s*\}\}").expect("valid template regex");
    let mut missing = Vec::new();
    for caps in re.captures_iter(input) {
        let token = caps.get(1).map(|m| m.as_str().trim()).unwrap_or("");
        if token.starts_with('$') {
            continue;
        }
        if !vars.contains_key(token) && !missing.iter().any(|m| m == token) {
            missing.push(token.to_owned());
        }
    }
    missing
}

/// Resolves the effective service key for an endpoint (falling back to parent folder).
pub fn effective_service_key(endpoint: &EndpointDoc, folders: &[FolderDoc]) -> String {
    if !endpoint.service.is_empty() {
        return endpoint.service.clone();
    }
    for folder in ancestor_folders(&endpoint.folder_path, folders) {
        if !folder.service.is_empty() {
            return folder.service.clone();
        }
    }
    "default".to_owned()
}

/// Resolves a service `(key, url)` from an environment with 3-tier fallback:
/// 1. Exact or ASCII case-insensitive match for `requested_key`
/// 2. `"default"` service entry
/// 3. First non-empty service entry in `env.services`
pub fn resolve_env_service_entry<'a>(
    env: &'a EnvironmentDoc,
    requested_key: &str,
) -> Option<(&'a str, &'a str)> {
    let req = requested_key.trim();
    if !req.is_empty() {
        if let Some((k, v)) = env.services.get_key_value(req) {
            if !v.trim().is_empty() {
                return Some((k.as_str(), v.as_str()));
            }
        }
        if let Some((k, v)) = env
            .services
            .iter()
            .find(|(k, v)| k.eq_ignore_ascii_case(req) && !v.trim().is_empty())
        {
            return Some((k.as_str(), v.as_str()));
        }
    }
    if let Some((k, v)) = env.services.get_key_value("default") {
        if !v.trim().is_empty() {
            return Some((k.as_str(), v.as_str()));
        }
    }
    env.services
        .iter()
        .find(|(_, v)| !v.trim().is_empty())
        .map(|(k, v)| (k.as_str(), v.as_str()))
}

/// Joins a base URL (or empty string) with relative path segments without duplicate slashes.
pub fn join_url_segments(base: &str, segments: &[String]) -> String {
    let mut out = base.trim().trim_end_matches('/').to_owned();
    let had_base = !out.is_empty();
    let mut first_leading_slash = false;
    for raw in segments {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !had_base && out.is_empty() && trimmed.starts_with('/') {
            first_leading_slash = true;
        }
        let clean = trimmed.trim_matches('/');
        if clean.is_empty() {
            continue;
        }
        if out.is_empty() {
            if first_leading_slash {
                out.push('/');
            }
            out.push_str(clean);
        } else {
            out.push('/');
            out.push_str(clean);
        }
    }
    if out.is_empty() && first_leading_slash {
        "/".to_owned()
    } else {
        out
    }
}

/// Resolves the effective base URL (`service_base` + stacked ancestor/self `path_prefix`) for a folder.
pub fn resolve_folder_base_url(
    folder: &FolderDoc,
    project: &ProjectData,
    env_id: &str,
    vars: &BTreeMap<String, String>,
) -> String {
    let target_rel = folder.rel_path.trim_matches('/');
    let mut merged_folders: Vec<FolderDoc> = project
        .folders
        .iter()
        .filter(|f| f.rel_path.trim_matches('/') != target_rel)
        .cloned()
        .collect();
    merged_folders.push(folder.clone());

    let mut ancestors = ancestor_folders(target_rel, &merged_folders);
    let svc_key = ancestors
        .iter()
        .find(|f| !f.service.trim().is_empty())
        .map(|f| f.service.trim().to_owned())
        .unwrap_or_else(|| "default".to_owned());
    let svc_base = find_env(project, env_id)
        .and_then(|e| resolve_env_service_entry(e, &svc_key))
        .map(|(_, s)| interpolate(s, vars))
        .unwrap_or_default();

    ancestors.reverse();
    let prefixes: Vec<String> = ancestors
        .iter()
        .map(|f| interpolate(f.path_prefix.trim(), vars))
        .filter(|p| !p.is_empty())
        .collect();
    join_url_segments(&svc_base, &prefixes)
}

/// Merges query parameters across layers (`project -> ancestor folders (outer -> inner) -> endpoint`).
/// An inner layer declaring a key replaces all outer entries for that key (including `enabled: false`
/// to suppress an inherited query parameter), while preserving multiple entries within a single layer.
fn merge_layered_query(layers: &[&[KvParam]]) -> Vec<KvParam> {
    let mut ordered: Vec<(String, Vec<KvParam>)> = Vec::new();
    for layer in layers {
        let mut grouped: Vec<(String, Vec<KvParam>)> = Vec::new();
        for q in *layer {
            let key = q.key.trim();
            if key.is_empty() {
                continue;
            }
            if let Some((_, list)) = grouped.iter_mut().find(|(k, _)| k == key) {
                list.push(q.clone());
            } else {
                grouped.push((key.to_owned(), vec![q.clone()]));
            }
        }
        for (key, items) in grouped {
            if let Some((_, existing)) = ordered.iter_mut().find(|(k, _)| k == &key) {
                *existing = items;
            } else {
                ordered.push((key, items));
            }
        }
    }
    ordered
        .into_iter()
        .flat_map(|(_, items)| items.into_iter())
        .filter(|q| q.enabled)
        .collect()
}

/// Extracts deduplicated REST path parameter keys from `{name}` (single braces, ignoring `{{var}}`)
/// and segment-leading `:name` placeholders (ignoring `scheme://host:port` and `:verb` suffixes).
pub fn extract_path_param_keys(raw_path: &str) -> Vec<String> {
    let before_qf = raw_path.split(['?', '#']).next().unwrap_or(raw_path).trim();
    let route_path = match before_qf.find("://") {
        Some(scheme_end)
            if scheme_end > 0
                && before_qf[..scheme_end]
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.')) =>
        {
            let after_scheme = &before_qf[scheme_end + 3..];
            match after_scheme.find('/') {
                Some(slash) => &after_scheme[slash..],
                None => "",
            }
        }
        _ => before_qf,
    };

    let mut out: Vec<String> = Vec::new();
    for seg in route_path.split('/') {
        let bytes = seg.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'{' {
                if i + 1 < bytes.len() && bytes[i + 1] == b'{' {
                    if let Some(rel_end) = seg[i + 2..].find("}}") {
                        i = i + 2 + rel_end + 2;
                        continue;
                    }
                    break;
                }
                if let Some(rel_end) = seg[i + 1..].find('}') {
                    let inner = seg[i + 1..i + 1 + rel_end].trim();
                    if !inner.is_empty()
                        && !inner
                            .chars()
                            .any(|c| c.is_whitespace() || matches!(c, '{' | '}' | '/'))
                        && !out.iter().any(|k| k == inner)
                    {
                        out.push(inner.to_owned());
                    }
                    i = i + 1 + rel_end + 1;
                    continue;
                }
                break;
            }
            i += 1;
        }
        if let Some(colon_name) = seg.strip_prefix(':') {
            let mut chars = colon_name.chars();
            let valid = chars
                .next()
                .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
                && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'));
            if valid && !out.iter().any(|k| k == colon_name) {
                out.push(colon_name.to_owned());
            }
        }
    }
    out
}

/// Ensures every `{name}` / `:name` placeholder in `raw_path` has a corresponding enabled entry in `params`.
pub fn sync_path_params_from_path(raw_path: &str, params: &mut Vec<KvParam>) {
    for key in extract_path_param_keys(raw_path) {
        if !params.iter().any(|p| p.key.trim() == key) {
            params.push(KvParam {
                key,
                value: String::new(),
                enabled: true,
                param_type: "string".to_owned(),
                required: true,
                ..KvParam::default()
            });
        }
    }
}

/// Substitutes enabled, non-empty path parameters into `{key}` and segment-leading `:key` placeholders
/// in the route portion of `url_or_path` (preserving `scheme://host:port`, `{{var}}`, and `?query`).
pub fn substitute_path_params(
    url_or_path: &str,
    path_params: &[KvParam],
    vars: &BTreeMap<String, String>,
) -> String {
    const PATH_SEGMENT_ENCODE_SET: &percent_encoding::AsciiSet =
        &percent_encoding::NON_ALPHANUMERIC
            .remove(b'-')
            .remove(b'_')
            .remove(b'.')
            .remove(b'~');

    let mut map: HashMap<&str, String> = HashMap::new();
    for p in path_params {
        let key = p.key.trim();
        if !p.enabled || key.is_empty() {
            continue;
        }
        let resolved = interpolate(&p.value, vars);
        if resolved.is_empty() {
            continue;
        }
        let encoded =
            percent_encoding::utf8_percent_encode(&resolved, PATH_SEGMENT_ENCODE_SET).to_string();
        map.insert(key, encoded);
    }
    if map.is_empty() {
        return url_or_path.to_owned();
    }

    let (before_qf, qf_suffix) = match url_or_path.find(['?', '#']) {
        Some(idx) => (&url_or_path[..idx], &url_or_path[idx..]),
        None => (url_or_path, ""),
    };
    let (authority_prefix, route_path) = match before_qf.find("://") {
        Some(scheme_end)
            if scheme_end > 0
                && before_qf[..scheme_end]
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.')) =>
        {
            let after_scheme = &before_qf[scheme_end + 3..];
            match after_scheme.find('/') {
                Some(slash) => {
                    let split_at = scheme_end + 3 + slash;
                    (&before_qf[..split_at], &before_qf[split_at..])
                }
                None => (before_qf, ""),
            }
        }
        _ => ("", before_qf),
    };
    if route_path.is_empty() {
        return url_or_path.to_owned();
    }

    let substituted_route: String = route_path
        .split('/')
        .map(|seg| {
            if let Some(colon_name) = seg.strip_prefix(':') {
                if let Some(encoded) = map.get(colon_name) {
                    return encoded.clone();
                }
            }
            if !seg.contains('{') {
                return seg.to_owned();
            }
            let mut out = String::with_capacity(seg.len());
            let mut i = 0;
            while i < seg.len() {
                match seg[i..].find('{') {
                    None => {
                        out.push_str(&seg[i..]);
                        break;
                    }
                    Some(rel) => {
                        let brace = i + rel;
                        out.push_str(&seg[i..brace]);
                        if seg[brace..].starts_with("{{") {
                            if let Some(rel_end) = seg[brace + 2..].find("}}") {
                                let end = brace + 2 + rel_end + 2;
                                out.push_str(&seg[brace..end]);
                                i = end;
                            } else {
                                out.push_str(&seg[brace..]);
                                break;
                            }
                        } else if let Some(rel_close) = seg[brace + 1..].find('}') {
                            let close = brace + 1 + rel_close;
                            let key = seg[brace + 1..close].trim();
                            if let Some(encoded) = map.get(key) {
                                out.push_str(encoded);
                            } else {
                                out.push_str(&seg[brace..=close]);
                            }
                            i = close + 1;
                        } else {
                            out.push_str(&seg[brace..]);
                            break;
                        }
                    }
                }
            }
            out
        })
        .collect::<Vec<String>>()
        .join("/");

    format!("{authority_prefix}{substituted_route}{qf_suffix}")
}

/// Resolves the full target URL (combining active environment's service base URL,
/// stacked folder `path_prefix`, interpolated path, substituted path parameters, and 3-tier inherited query parameters).
pub fn resolve_endpoint_url(
    endpoint: &EndpointDoc,
    project: &ProjectData,
    env_id: &str,
    vars: &BTreeMap<String, String>,
) -> String {
    let raw_path = interpolate(endpoint.path.trim(), vars);
    let mut ancestors = ancestor_folders(&endpoint.folder_path, &project.folders);
    ancestors.reverse(); // outermost -> innermost

    let base = if raw_path.starts_with("http://")
        || raw_path.starts_with("https://")
        || raw_path.starts_with("ws://")
        || raw_path.starts_with("wss://")
    {
        raw_path
    } else {
        let svc_key = effective_service_key(endpoint, &project.folders);
        let svc_base = find_env(project, env_id)
            .and_then(|e| resolve_env_service_entry(e, &svc_key))
            .map(|(_, s)| interpolate(s, vars))
            .unwrap_or_default();

        // Preserve any query string embedded inside `raw_path` (e.g. `/v1/orders?raw=1`)
        let (path_only, inline_query) = match raw_path.split_once('?') {
            Some((p, q)) => (p.to_owned(), Some(q.to_owned())),
            None => (raw_path.clone(), None),
        };
        let mut segments: Vec<String> = ancestors
            .iter()
            .map(|f| interpolate(f.path_prefix.trim(), vars))
            .filter(|p| !p.is_empty())
            .collect();
        if !path_only.trim().is_empty() {
            segments.push(path_only);
        }
        let joined = join_url_segments(&svc_base, &segments);
        match inline_query {
            Some(q) if !q.is_empty() => format!("{joined}?{q}"),
            _ => joined,
        }
    };

    let base = if matches!(
        endpoint.kind,
        crate::model::ProtocolKind::Http
            | crate::model::ProtocolKind::Ws
            | crate::model::ProtocolKind::Aisse
    ) {
        substitute_path_params(&base, &endpoint.path_params, vars)
    } else {
        base
    };

    // Append enabled 3-tier inherited query parameters for HTTP / WS endpoints.
    // In AI SSE, `endpoint.query` holds prompt template variables rather than URL query strings.
    if matches!(
        endpoint.kind,
        crate::model::ProtocolKind::Http | crate::model::ProtocolKind::Ws
    ) {
        let mut layers: Vec<&[KvParam]> = Vec::with_capacity(ancestors.len() + 2);
        layers.push(&project.query);
        for folder in &ancestors {
            layers.push(&folder.query);
        }
        layers.push(&endpoint.query);
        let effective_query = merge_layered_query(&layers);
        let mut pairs = Vec::new();
        for q in &effective_query {
            let k = percent_encoding::utf8_percent_encode(
                &interpolate(&q.key, vars),
                percent_encoding::NON_ALPHANUMERIC,
            )
            .to_string();
            let v = percent_encoding::utf8_percent_encode(
                &interpolate(&q.value, vars),
                percent_encoding::NON_ALPHANUMERIC,
            )
            .to_string();
            pairs.push(format!("{k}={v}"));
        }
        if !pairs.is_empty() {
            let sep = if base.contains('?') { '&' } else { '?' };
            return format!("{base}{sep}{}", pairs.join("&"));
        }
    }
    base
}

/// Resolves 3-tier assertions (`project -> ancestor folders (outer -> inner) -> endpoint`).
pub fn resolve_effective_assertions(
    endpoint: &EndpointDoc,
    project: &ProjectData,
) -> Vec<AssertionRule> {
    let mut out = Vec::new();
    out.extend(project.pipeline.assertions.iter().cloned());
    let mut ancestors = ancestor_folders(&endpoint.folder_path, &project.folders);
    ancestors.reverse();
    for folder in ancestors {
        out.extend(folder.pipeline.assertions.iter().cloned());
    }
    out.extend(endpoint.pipeline.assertions.iter().cloned());
    out
}

/// Resolves inherited headers (project -> ancestor folders -> endpoint) and applies effective Auth.
pub fn resolve_effective_headers_and_auth(
    endpoint: &EndpointDoc,
    project: &ProjectData,
    vars: &BTreeMap<String, String>,
) -> (Vec<(String, String)>, Vec<(String, String)>) {
    let mut headers: BTreeMap<String, (String, String)> = BTreeMap::new();
    for h in &project.headers {
        if h.enabled && !h.key.trim().is_empty() {
            headers.insert(
                h.key.to_ascii_lowercase(),
                (h.key.clone(), interpolate(&h.value, vars)),
            );
        }
    }
    // Apply ancestor folders from outermost to innermost.
    let mut ancestors = ancestor_folders(&endpoint.folder_path, &project.folders);
    ancestors.reverse();
    for folder in &ancestors {
        for h in &folder.headers {
            if h.enabled && !h.key.trim().is_empty() {
                headers.insert(
                    h.key.to_ascii_lowercase(),
                    (h.key.clone(), interpolate(&h.value, vars)),
                );
            }
        }
    }
    for h in &endpoint.headers {
        if h.enabled && !h.key.trim().is_empty() {
            headers.insert(
                h.key.to_ascii_lowercase(),
                (h.key.clone(), interpolate(&h.value, vars)),
            );
        }
    }

    let auth = resolve_effective_auth(endpoint, project);
    let mut extra_query = Vec::new();
    match auth.auth_type.as_str() {
        "bearer" => {
            let token = interpolate(&auth.token, vars);
            if !token.is_empty() && !headers.contains_key("authorization") {
                headers.insert(
                    "authorization".to_owned(),
                    ("Authorization".to_owned(), format!("Bearer {token}")),
                );
            }
        }
        "basic" => {
            let u = interpolate(&auth.username, vars);
            let p = interpolate(&auth.password, vars);
            if !headers.contains_key("authorization") {
                let encoded = BASE64.encode(format!("{u}:{p}").as_bytes());
                headers.insert(
                    "authorization".to_owned(),
                    ("Authorization".to_owned(), format!("Basic {encoded}")),
                );
            }
        }
        "apiKey" | "apikey" | "api_key" => {
            let k = interpolate(&auth.api_key_name, vars);
            let v = interpolate(&auth.api_key_value, vars);
            if !k.is_empty() {
                if auth.api_key_in == "query" {
                    extra_query.push((k, v));
                } else {
                    headers.insert(k.to_ascii_lowercase(), (k, v));
                }
            }
        }
        _ => {}
    }

    (headers.into_values().collect(), extra_query)
}

pub fn resolve_effective_auth(endpoint: &EndpointDoc, project: &ProjectData) -> AuthConfig {
    if !endpoint.auth.auth_type.is_empty() && endpoint.auth.auth_type != "inherit" {
        return endpoint.auth.clone();
    }
    for folder in ancestor_folders(&endpoint.folder_path, &project.folders) {
        if !folder.auth.auth_type.is_empty() && folder.auth.auth_type != "inherit" {
            return folder.auth.clone();
        }
    }
    project.auth.clone()
}

/// Returns matching folders from innermost (`folder_path`) up to root.
pub fn ancestor_folders<'a>(folder_path: &str, folders: &'a [FolderDoc]) -> Vec<&'a FolderDoc> {
    let mut out = Vec::new();
    let mut cur = folder_path.trim_matches('/').to_owned();
    while !cur.is_empty() {
        if let Some(f) = folders
            .iter()
            .find(|f| f.rel_path.trim_matches('/') == cur)
        {
            out.push(f);
        }
        match cur.rfind('/') {
            Some(idx) => cur.truncate(idx),
            None => break,
        }
    }
    out
}

/// Merges prompt variables (`endpoint.query` for AI SSE) into template variables.
pub fn merge_prompt_vars(endpoint: &EndpointDoc, base: &BTreeMap<String, String>) -> BTreeMap<String, String> {
    let mut out = base.clone();
    if endpoint.kind == crate::model::ProtocolKind::Aisse {
        for q in &endpoint.query {
            if q.enabled && !q.key.trim().is_empty() {
                out.insert(q.key.clone(), interpolate(&q.value, base));
            }
        }
    }
    out
}

/// Helper to convert resolved header tuples to `KvParam` list.
pub fn headers_to_kv(headers: &[(String, String)]) -> Vec<KvParam> {
    headers
        .iter()
        .map(|(k, v)| KvParam::simple(k.clone(), v.clone()))
        .collect()
}
