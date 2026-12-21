//! Interoperability: cURL parser, Claude/Cursor `mcpServers` JSON importer,
//! OpenAPI 3.0/3.1 non-destructive sync importer, Postman v2.1 / Apifox importer,
//! multi-language code generation, Markdown / OpenAPI 3.1 / Interactive HTML export.

use std::{collections::BTreeMap, path::Path};

use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Map as JsonMap, Value, json};
use url::Url;

use crate::{
    engine::body::{self, kind_for_media_type, media_type},
    env::{
        interpolate, merge_prompt_vars, resolve_effective_headers_and_auth, resolve_endpoint_url,
        resolve_variables,
    },
    model::{
        AuthConfig, EndpointDoc, EndpointStatus, EnvNetworkConfig, EnvironmentDoc, FolderDoc,
        KvParam, ProjectData, ProtocolKind, SavedCase, SchemaDoc,
    },
    schema,
    workspace,
};

/// Parses a `curl ...` shell command into a ready-to-run `EndpointDoc`.
/// Automatically detects AI SSE requests when `"stream": true` or `Accept: text/event-stream` is present.
pub fn parse_curl(raw: &str) -> Result<EndpointDoc, String> {
    let normalized = raw.replace("\\\r\n", " ").replace("\\\n", " ");
    let tokens = shell_split(&normalized);
    if tokens.is_empty() {
        return Err("Empty cURL command".to_owned());
    }
    let start = if tokens[0].eq_ignore_ascii_case("curl") {
        1
    } else {
        0
    };

    let mut method = String::new();
    let mut url_str = String::new();
    let mut headers: Vec<KvParam> = Vec::new();
    let mut body_parts: Vec<String> = Vec::new();
    let mut fields = Vec::new();
    let mut needs_file = false;
    let mut auth = AuthConfig {
        auth_type: "none".to_owned(),
        ..AuthConfig::default()
    };

    let mut i = start;
    while i < tokens.len() {
        let tok = tokens[i].as_str();
        match tok {
            "-X" | "--request" => {
                if let Some(m) = tokens.get(i + 1) {
                    method = m.to_ascii_uppercase();
                    i += 2;
                    continue;
                }
            }
            "-H" | "--header" => {
                if let Some(h) = tokens.get(i + 1) {
                    if let Some((k, v)) = h.split_once(':') {
                        let key = k.trim();
                        let val = v.trim();
                        if key.eq_ignore_ascii_case("authorization") {
                            if let Some(tok_val) = val.strip_prefix("Bearer ").or_else(|| val.strip_prefix("bearer ")) {
                                auth = AuthConfig {
                                    auth_type: "bearer".to_owned(),
                                    token: tok_val.trim().to_owned(),
                                    ..AuthConfig::default()
                                };
                            } else {
                                headers.push(KvParam::simple(key, val));
                            }
                        } else {
                            headers.push(KvParam::simple(key, val));
                        }
                    }
                    i += 2;
                    continue;
                }
            }
            "-F" | "--form" | "--form-string" => {
                if let Some((key, value)) = tokens.get(i + 1).and_then(|s| s.split_once('=')) {
                    let is_file = tok != "--form-string" && value.starts_with(['@', '<']);
                    fields.push(import_form_field(key, value, true, is_file));
                    i += 2;
                    continue;
                }
            }
            "-d" | "--data" | "--data-raw" | "--data-binary" | "--data-ascii" => {
                if let Some(d) = tokens.get(i + 1) {
                    if tok != "--data-raw" && d.starts_with('@') {
                        needs_file = true;
                    } else {
                        body_parts.push(d.clone());
                    }
                    i += 2;
                    continue;
                }
            }
            "-u" | "--user" => {
                if let Some(u) = tokens.get(i + 1) {
                    let (user, pass) = u.split_once(':').unwrap_or((u, ""));
                    auth = AuthConfig {
                        auth_type: "basic".to_owned(),
                        username: user.to_owned(),
                        password: pass.to_owned(),
                        ..AuthConfig::default()
                    };
                    i += 2;
                    continue;
                }
            }
            "-k" | "--insecure" | "-s" | "--silent" | "-i" | "--include" | "-L" | "--location"
            | "-N" | "--no-buffer" | "--compressed" => {
                i += 1;
                continue;
            }
            "--url" => {
                if let Some(u) = tokens.get(i + 1) {
                    url_str = u.clone();
                    i += 2;
                    continue;
                }
            }
            other if !other.starts_with('-') => {
                if url_str.is_empty()
                    && (other.starts_with("http://")
                        || other.starts_with("https://")
                        || other.starts_with("ws://")
                        || other.starts_with("wss://")
                        || other.contains('.'))
                {
                    url_str = other.to_owned();
                }
            }
            _ => {}
        }
        i += 1;
    }

    if url_str.is_empty() {
        return Err("No URL found in cURL command".to_owned());
    }
    if !url_str.contains("://") {
        url_str = format!("https://{url_str}");
    }

    let has_fields = !fields.is_empty();
    let body = if has_fields {
        Value::Array(fields).to_string()
    } else {
        body_parts.join("&")
    };
    if method.is_empty() {
        method = if body.is_empty() && !needs_file {
            "GET".to_owned()
        } else {
            "POST".to_owned()
        };
    }

    let mut query = Vec::new();
    let mut clean_url = url_str.clone();
    let mut name = String::from("Imported cURL");
    if let Ok(mut parsed) = Url::parse(&url_str) {
        for (k, v) in parsed.query_pairs() {
            query.push(KvParam::simple(k.into_owned(), v.into_owned()));
        }
        parsed.set_query(None);
        clean_url = parsed.to_string();
        let path_part = parsed.path().trim_matches('/');
        if !path_part.is_empty() {
            name = format!("{method} /{path_part}");
        } else if let Some(host) = parsed.host_str() {
            name = format!("{method} {host}");
        }
    }

    // Detect AI SSE streaming requests automatically.
    let accept_sse = headers.iter().any(|h| {
        h.key.eq_ignore_ascii_case("accept") && h.value.to_ascii_lowercase().contains("event-stream")
    });
    let json_stream = serde_json::from_str::<Value>(&body)
        .ok()
        .and_then(|v| v.get("stream").and_then(Value::as_bool))
        .unwrap_or(false);
    let is_ai_sse = accept_sse || json_stream;

    let explicit_type = headers
        .iter()
        .find(|h| h.key.eq_ignore_ascii_case("content-type"))
        .map(|h| kind_for_media_type(&h.value));
    let body_type = match explicit_type {
        _ if has_fields => "form-data",
        _ if needs_file => "binary",
        _ if body.is_empty() && !is_ai_sse => "none",
        Some("binary" | "msgpack" | "form-data") => "text", // literal cURL data
        Some(kind) => kind,
        _ if body.trim_start().starts_with(['{', '[']) => "json",
        _ if body.trim_start().starts_with('<') => "xml",
        _ if body.contains('=') => "x-www-form-urlencoded",
        _ => "text",
    };
    let pretty_body = if body_type == "binary" {
        String::new()
    } else if body_type == "json" {
        serde_json::from_str::<Value>(&body)
            .and_then(|v| serde_json::to_string_pretty(&v))
            .unwrap_or(body)
    } else {
        body
    };

    let ai_adapter = if clean_url.contains("anthropic") {
        "anthropic"
    } else if clean_url.contains("generativelanguage.googleapis") {
        "gemini"
    } else if clean_url.contains("/responses") {
        "openai-responses"
    } else {
        "openai-chat"
    };

    Ok(EndpointDoc {
        kind: if is_ai_sse {
            ProtocolKind::Aisse
        } else {
            ProtocolKind::Http
        },
        name,
        status: EndpointStatus::Developing,
        method,
        path: clean_url,
        description: "由 cURL 命令解析导入".to_owned(),
        auth,
        headers,
        query,
        body_type: body_type.to_owned(),
        body: pretty_body,
        ai_adapter: ai_adapter.to_owned(),
        ..EndpointDoc::default()
    })
}

fn shell_split(input: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut cur = String::new();
    let mut in_single = false;
    let mut in_double = false;
    let mut escape = false;

    for ch in input.chars() {
        if escape {
            cur.push(ch);
            escape = false;
            continue;
        }
        if ch == '\\' && !in_single {
            escape = true;
            continue;
        }
        if ch == '\'' && !in_double {
            in_single = !in_single;
            continue;
        }
        if ch == '"' && !in_single {
            in_double = !in_double;
            continue;
        }
        if ch.is_whitespace() && !in_single && !in_double {
            if !cur.is_empty() {
                tokens.push(std::mem::take(&mut cur));
            }
            continue;
        }
        cur.push(ch);
    }
    if !cur.is_empty() {
        tokens.push(cur);
    }
    tokens
}

/// Imports Claude Desktop / Cursor `mcpServers` JSON into `mcp/<server>.mcp.yaml`.
pub fn import_mcp_servers_json(root: &Path, raw_json: &str) -> Result<Vec<String>, String> {
    let val: Value = serde_json::from_str(raw_json).map_err(|e| format!("Invalid JSON: {e}"))?;
    let servers = val
        .get("mcpServers")
        .or_else(|| val.get("servers"))
        .unwrap_or(&val)
        .as_object()
        .ok_or_else(|| "Expected JSON object containing `mcpServers`".to_owned())?;

    let mut created = Vec::new();
    for (name, cfg) in servers {
        let command = cfg
            .get("command")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let url = cfg
            .get("url")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let args: Vec<String> = cfg
            .get("args")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .map(ToOwned::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        let cwd = cfg
            .get("cwd")
            .and_then(Value::as_str)
            .unwrap_or(".")
            .to_owned();
        let mut env_map = BTreeMap::new();
        if let Some(obj) = cfg.get("env").and_then(Value::as_object) {
            for (k, v) in obj {
                if let Some(s) = v.as_str() {
                    env_map.insert(k.clone(), s.to_owned());
                }
            }
        }
        let transport_type = if !url.is_empty() {
            cfg.get("type")
                .and_then(Value::as_str)
                .unwrap_or("streamable_http")
                .to_owned()
        } else {
            "stdio".to_owned()
        };

        let slug = workspace::sanitize_slug(name);
        let rel_path = format!("mcp/{slug}.mcp.yaml");
        let doc = EndpointDoc {
            rel_path: rel_path.clone(),
            folder_path: "mcp".to_owned(),
            kind: ProtocolKind::Mcp,
            name: name.clone(),
            status: EndpointStatus::Released,
            tags: vec!["MCP".to_owned(), "Imported".to_owned()],
            description: format!("从 `mcpServers` 配置导入的 MCP Server (`{name}`)"),
            mcp_transport_type: transport_type,
            mcp_command: command,
            mcp_args: args,
            mcp_cwd: cwd,
            mcp_url: url,
            mcp_env: env_map,
            ..EndpointDoc::default()
        };
        workspace::save_endpoint_spec(root, &doc)?;
        created.push(rel_path);
    }
    Ok(created)
}

/// Imports OpenAPI 3.0/3.1 JSON or YAML into `schemas/` and `collections/`,
/// preserving existing `cases` and `pipeline` when updating matching endpoints.
pub fn import_openapi(root: &Path, spec_text: &str) -> Result<Vec<String>, String> {
    let doc: Value = serde_json::from_str(spec_text)
        .or_else(|_| serde_yaml_ng::from_str(spec_text))
        .map_err(|e| format!("Failed to parse OpenAPI JSON/YAML: {e}"))?;

    let existing_project = workspace::load_project(root, None).ok();
    let mut imported_paths = Vec::new();

    // 1. Import components.schemas into schemas/
    if let Some(schemas_obj) = doc
        .pointer("/components/schemas")
        .and_then(Value::as_object)
    {
        for (name, schema_val) in schemas_obj {
            let sdoc = SchemaDoc {
                rel_path: format!("schemas/{}.schema.yaml", workspace::sanitize_slug(name)),
                name: name.clone(),
                description: schema_val
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned(),
                schema_json: serde_json::to_string_pretty(schema_val)
                    .unwrap_or_else(|_| "{}".to_owned()),
            };
            let rel = workspace::save_schema(root, &sdoc)?;
            imported_paths.push(rel);
        }
    }

    // 2. Import paths into collections/
    if let Some(paths_obj) = doc.get("paths").and_then(Value::as_object) {
        for (path_key, path_item) in paths_obj {
            let Some(methods_obj) = path_item.as_object() else {
                continue;
            };
            for (method_key, op) in methods_obj {
                let method_upper = method_key.to_ascii_uppercase();
                if !matches!(
                    method_upper.as_str(),
                    "GET"
                        | "HEAD"
                        | "POST"
                        | "PUT"
                        | "DELETE"
                        | "CONNECT"
                        | "OPTIONS"
                        | "TRACE"
                        | "PATCH"
                        | "QUERY"
                ) {
                    continue;
                }
                let summary = op
                    .get("summary")
                    .and_then(Value::as_str)
                    .unwrap_or(path_key)
                    .to_owned();
                let description = op
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let tag = op
                    .get("tags")
                    .and_then(Value::as_array)
                    .and_then(|a| a.first())
                    .and_then(Value::as_str)
                    .unwrap_or("imported");
                let folder_slug = workspace::sanitize_slug(tag);
                let op_slug = workspace::sanitize_slug(&format!("{method_key}_{path_key}"));
                let rel_path = format!("collections/{folder_slug}/{op_slug}.http.yaml");

                let mut headers = Vec::new();
                let mut query = Vec::new();
                if let Some(params) = op.get("parameters").and_then(Value::as_array) {
                    for p in params {
                        let pin = p.get("in").and_then(Value::as_str).unwrap_or("");
                        let pname = p.get("name").and_then(Value::as_str).unwrap_or("").to_owned();
                        if pname.is_empty() {
                            continue;
                        }
                        let required = p.get("required").and_then(Value::as_bool).unwrap_or(false);
                        let pdesc = p
                            .get("description")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_owned();
                        let ptype = p
                            .pointer("/schema/type")
                            .and_then(Value::as_str)
                            .unwrap_or("string")
                            .to_owned();
                        let enum_values: Vec<String> = p
                            .pointer("/schema/enum")
                            .and_then(Value::as_array)
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(Value::as_str)
                                    .map(ToOwned::to_owned)
                                    .collect()
                            })
                            .unwrap_or_default();
                        let kv = KvParam {
                            key: pname,
                            value: String::new(),
                            enabled: required,
                            param_type: if !enum_values.is_empty() {
                                "enum".to_owned()
                            } else {
                                ptype
                            },
                            required,
                            description: pdesc,
                            example: String::new(),
                            enum_values,
                        };
                        if pin == "header" {
                            headers.push(kv);
                        } else if pin == "query" {
                            query.push(kv);
                        }
                    }
                }

                let media = op
                    .pointer("/requestBody/content")
                    .and_then(Value::as_object)
                    .and_then(|content| {
                        content.iter().find(|(k, _)| *k == "application/json")
                            .or_else(|| content.iter().next())
                    });
                let body_schema_json = media
                    .and_then(|(_, value)| value.get("schema"))
                    .and_then(|s| serde_json::to_string_pretty(s).ok())
                    .unwrap_or_default();

                let mut response_schemas = BTreeMap::new();
                if let Some(resps) = op.get("responses").and_then(Value::as_object) {
                    for (code, rval) in resps {
                        if let Some(s) = rval.pointer("/content/application~1json/schema") {
                            if let Ok(pretty) = serde_json::to_string_pretty(s) {
                                response_schemas.insert(code.clone(), pretty);
                            }
                        }
                    }
                }

                // Preserve existing cases & pipeline on incremental sync!
                let existing = existing_project
                    .as_ref()
                    .and_then(|p| p.endpoints.iter().find(|e| e.rel_path == rel_path));

                let endpoint = EndpointDoc {
                    rel_path: rel_path.clone(),
                    folder_path: format!("collections/{folder_slug}"),
                    kind: ProtocolKind::Http,
                    name: summary,
                    status: EndpointStatus::Released,
                    tags: vec![tag.to_owned()],
                    service: "default".to_owned(),
                    method: method_upper,
                    path: path_key.clone(),
                    description,
                    auth: AuthConfig {
                        auth_type: "inherit".to_owned(),
                        ..AuthConfig::default()
                    },
                    headers,
                    query,
                    body_type: existing
                        .filter(|ep| !ep.body.is_empty())
                        .map(|ep| ep.body_type.clone())
                        .unwrap_or_else(|| {
                            media.map(|(mime, _)| kind_for_media_type(mime)).unwrap_or("none").into()
                        }),
                    body: existing.map(|e| e.body.clone()).unwrap_or_default(),
                    body_schema_json,
                    response_schemas,
                    pipeline: existing.map(|e| e.pipeline.clone()).unwrap_or_default(),
                    cases: existing.map(|e| e.cases.clone()).unwrap_or_default(),
                    ..EndpointDoc::default()
                };

                workspace::save_endpoint_spec(root, &endpoint)?;
                imported_paths.push(rel_path);
            }
        }
    }

    Ok(imported_paths)
}

/// Generates runnable client code in `curl`, `rust`, `typescript`, `python`, `go`, or `grpcurl`.
pub fn generate_code(
    endpoint: &EndpointDoc,
    project: &ProjectData,
    env_id: &str,
    lang: &str,
) -> String {
    let (base_vars, _) = resolve_variables(project, env_id, &BTreeMap::new());
    let vars = merge_prompt_vars(endpoint, &base_vars);
    let url = resolve_endpoint_url(endpoint, project, env_id, &vars);
    let (mut headers, _) = resolve_effective_headers_and_auth(endpoint, project, &vars);

    if endpoint.kind == ProtocolKind::Grpc || lang == "grpcurl" {
        let body = interpolate(&endpoint.body, &vars);
        let target = url
            .trim_start_matches("http://")
            .trim_start_matches("https://");
        let mut lines = vec![format!("grpcurl -plaintext \\")];
        for (k, v) in &headers {
            lines.push(format!("  -H '{k}: {v}' \\"));
        }
        let compact = body.replace('\n', " ");
        lines.push(format!("  -d '{compact}' \\"));
        lines.push(format!(
            "  {target} {}/{}",
            endpoint.grpc_service, endpoint.grpc_method
        ));
        return lines.join("\n");
    }

    // Use the same bytes and headers as Send. In particular, never emit an
    // editor's list of form rows or its attachment wrapper as JSON.
    let data = match body::encode(endpoint, &vars, &mut headers) {
        Ok(bytes) => bytes,
        Err(err) => return format!("无法生成调用代码 · {err}"),
    };
    let binary = matches!(
        endpoint.body_type.as_str(),
        "binary" | "form-data" | "formdata" | "msgpack"
    );
    let body = if binary {
        STANDARD.encode(&data)
    } else {
        String::from_utf8_lossy(&data).into_owned()
    };
    let quoted = Value::String(body.clone()).to_string();

    match lang.to_ascii_lowercase().as_str() {
        "curl" => {
            let prefix = if binary {
                format!("printf '%s' '{body}' | base64 -d | ")
            } else {
                String::new()
            };
            let mut lines = vec![format!("{prefix}curl -X {} '{url}' \\", endpoint.method)];
            for (k, v) in &headers {
                lines.push(format!("  -H '{k}: {v}' \\"));
            }
            if binary {
                lines.push("  --data-binary @-".to_owned());
            } else if !body.is_empty() {
                let escaped = body.replace('\'', "'\\''");
                lines.push(format!("  --data-raw '{escaped}'"));
            } else if let Some(last) = lines.last_mut() {
                if last.ends_with(" \\") {
                    last.truncate(last.len() - 2);
                }
            }
            lines.join("\n")
        }
        "rust" => {
            let mut out = String::from("let client = reqwest::Client::new();\n");
            let m_lower = endpoint.method.trim().to_ascii_lowercase();
            let m_upper = if endpoint.method.trim().is_empty() {
                "GET".to_owned()
            } else {
                endpoint.method.trim().to_ascii_uppercase()
            };
            if matches!(
                m_lower.as_str(),
                "get" | "post" | "put" | "patch" | "delete" | "head"
            ) {
                out.push_str(&format!("let res = client.{m_lower}(\"{url}\")\n"));
            } else {
                out.push_str(&format!(
                    "let res = client.request(reqwest::Method::from_bytes(b\"{m_upper}\")?, \"{url}\")\n"
                ));
            }
            for (k, v) in &headers {
                out.push_str(&format!("    .header(\"{k}\", \"{}\")\n", v.replace('"', "\\\"")));
            }
            if binary {
                out.insert_str(0, "use base64::{Engine, engine::general_purpose::STANDARD};\n");
                out.push_str(&format!("    .body(STANDARD.decode({quoted})?)\n"));
            } else if !body.is_empty() {
                out.push_str(&format!("    .body({body:?})\n"));
            }
            out.push_str("    .send()\n    .await?;\nprintln!(\"{}\", res.text().await?);");
            out
        }
        "typescript" | "ts" | "fetch" => {
            let mut h_lines = String::new();
            for (k, v) in &headers {
                h_lines.push_str(&format!("    \"{k}\": \"{}\",\n", v.replace('"', "\\\"")));
            }
            let body_prop = if binary {
                format!("  body: Uint8Array.from(atob({quoted}), c => c.charCodeAt(0)),\n")
            } else if body.is_empty() {
                String::new()
            } else {
                format!("  body: {quoted},\n")
            };
            format!(
                "const response = await fetch(\"{url}\", {{\n  method: \"{}\",\n  headers: {{\n{h_lines}  }},\n{body_prop}}});\nconsole.log(await response.text());",
                endpoint.method
            )
        }
        "python" => {
            let mut h_lines = String::new();
            for (k, v) in &headers {
                h_lines.push_str(&format!("    \"{k}\": \"{}\",\n", v.replace('"', "\\\"")));
            }
            let imports = if binary { "import base64\n" } else { "" };
            let data_arg = if binary {
                format!(",\n    content=base64.b64decode({quoted})")
            } else if body.is_empty() {
                String::new()
            } else {
                format!(",\n    content={quoted}")
            };
            format!(
                "{imports}import httpx\n\nheaders = {{\n{h_lines}}}\nresp = httpx.request(\"{}\", \"{url}\", headers=headers{data_arg})\nprint(resp.status_code, resp.text)",
                endpoint.method
            )
        }
        "go" => {
            let (setup, body_var) = if binary {
                (format!("data, _ := base64.StdEncoding.DecodeString({quoted})\n"), "bytes.NewReader(data)".to_owned())
            } else if body.is_empty() {
                (String::new(), "nil".to_owned())
            } else {
                (String::new(), format!("strings.NewReader({quoted})"))
            };
            let mut hdrs = String::new();
            for (k, v) in &headers {
                hdrs.push_str(&format!("req.Header.Set(\"{k}\", \"{}\")\n", v.replace('"', "\\\"")));
            }
            format!(
                "{setup}req, _ := http.NewRequest(\"{}\", \"{url}\", {body_var})\n{hdrs}resp, err := http.DefaultClient.Do(req)",
                endpoint.method
            )
        }
        _ => generate_code(endpoint, project, env_id, "curl"),
    }
}

fn display_example(ep: &EndpointDoc) -> Option<String> {
    if ep.body.trim().is_empty() {
        return None;
    }
    match ep.body_type.as_str() {
        "binary" | "none" => None,
        "form-data" | "formdata" | "form" | "urlencoded" | "x-www-form-urlencoded" | "graphql" => {
            serde_json::to_string_pretty(&body::example(ep)?).ok()
        }
        _ => Some(ep.body.trim().to_owned()),
    }
}

/// Exports the full multi-protocol project specification as a clean Markdown document.
pub fn export_markdown_doc(project: &ProjectData) -> String {
    let mut md = format!("# {}\n\n", project.name);
    if !project.description.is_empty() {
        md.push_str(&format!("{}\n\n", project.description));
    }
    md.push_str("## 环境配置 (Environments)\n\n");
    for env in &project.environments {
        md.push_str(&format!("### {} (`{}`)\n", env.name, env.id));
        for (svc, url) in &env.services {
            md.push_str(&format!("- `{svc}`: `{url}`\n"));
        }
        md.push('\n');
    }

    md.push_str("## 接口文档 (Endpoints)\n\n");
    for ep in &project.endpoints {
        md.push_str(&format!(
            "### [{}] {}\n\n",
            ep.kind.as_str().to_ascii_uppercase(),
            ep.name
        ));
        md.push_str(&format!("- **Method / Path**: `{}` `{}`\n", ep.method, ep.path));
        if !ep.service.is_empty() {
            md.push_str(&format!("- **Service**: `{}`\n", ep.service));
        }
        if !ep.description.is_empty() {
            md.push_str(&format!("\n{}\n\n", ep.description.trim()));
        }
        if !ep.query.is_empty() {
            md.push_str("#### Query / Prompt 参数\n\n| 参数 | 类型 | 必填 | 说明 |\n| :--- | :--- | :--- | :--- |\n");
            for q in &ep.query {
                md.push_str(&format!(
                    "| `{}` | `{}` | {} | {} |\n",
                    q.key,
                    q.param_type,
                    if q.required { "是" } else { "否" },
                    q.description
                ));
            }
            md.push('\n');
        }
        if let Some(example) = display_example(ep) {
            let language = match ep.body_type.as_str() {
                "xml" => "xml",
                "text" => "text",
                _ => "json",
            };
            md.push_str(&format!("#### 请求示例\n\n```{language}\n"));
            md.push_str(&example);
            md.push_str("\n```\n\n");
        }
        if ep.kind == ProtocolKind::Mcp && !ep.mcp_tools_snapshot.is_empty() {
            md.push_str("#### MCP Tools 快照\n\n");
            for t in &ep.mcp_tools_snapshot {
                md.push_str(&format!("- **`{}`**: {}\n", t.name, t.description));
            }
            md.push('\n');
        }
    }
    md
}

// ---------------------------------------------------------------------------
// Phase 4: Postman v2.1 / Postman Environment / Apifox JSON Importer
// ---------------------------------------------------------------------------

/// Imports Postman Collection v2.1 JSON, Postman Environment JSON, or Apifox Export JSON
/// into the project's YAML directory (non-destructively preserving any existing `cases:`).
pub fn import_postman_or_apifox(root: &Path, raw_json: &str) -> Result<Vec<String>, String> {
    let val: Value =
        serde_json::from_str(raw_json).map_err(|e| format!("Invalid JSON payload: {e}"))?;

    // Case A: Postman Environment JSON
    let is_postman_env = val
        .get("_postman_variable_scope")
        .and_then(Value::as_str)
        .is_some_and(|s| s.eq_ignore_ascii_case("environment"))
        || (val.get("values").and_then(Value::as_array).is_some()
            && val.get("info").is_none()
            && val.get("item").is_none()
            && val.get("apiCollection").is_none());
    if is_postman_env {
        return import_postman_environment(root, &val);
    }

    // Case B: Apifox Export JSON
    let is_apifox = val.get("apifoxProject").is_some()
        || val.get("apiCollection").is_some()
        || val.get("schemaCollection").is_some();
    if is_apifox {
        return import_apifox_json(root, &val);
    }

    // Case C: Postman Collection v2.1 JSON
    if val.get("item").and_then(Value::as_array).is_some() {
        return import_postman_collection_v21(root, &val);
    }

    Err(
        "Unrecognized JSON format: expected Postman Collection v2.1, Postman Environment, or Apifox export JSON"
            .to_owned(),
    )
}

fn import_postman_environment(root: &Path, val: &Value) -> Result<Vec<String>, String> {
    let env_name = val
        .get("name")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("Imported Postman Env")
        .to_owned();
    let env_id = workspace::sanitize_slug(&env_name);

    let mut variables = BTreeMap::new();
    let mut services = BTreeMap::new();
    let mut secrets = workspace::load_local_secrets(root);
    let mut secrets_changed = false;

    if let Some(values) = val.get("values").and_then(Value::as_array) {
        for item in values {
            let enabled = item.get("enabled").and_then(Value::as_bool).unwrap_or(true);
            if !enabled {
                continue;
            }
            let key = item
                .get("key")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if key.is_empty() {
                continue;
            }
            let v = value_to_plain_string(item.get("value"));
            let is_secret = item
                .get("type")
                .and_then(Value::as_str)
                .is_some_and(|t| t.eq_ignore_ascii_case("secret"));
            if is_secret {
                secrets.insert(key.to_owned(), v);
                secrets_changed = true;
            } else {
                if matches!(
                    key.to_ascii_lowercase().as_str(),
                    "baseurl" | "base_url" | "host" | "api_url"
                ) && (v.starts_with("http://") || v.starts_with("https://"))
                {
                    services.entry("default".to_owned()).or_insert_with(|| v.clone());
                }
                variables.insert(key.to_owned(), v);
            }
        }
    }

    if !services.contains_key("default") {
        services.insert("default".to_owned(), "http://127.0.0.1:8080".to_owned());
    }

    let env_doc = EnvironmentDoc {
        id: env_id.clone(),
        name: env_name,
        color: "#06b6d4".to_owned(),
        network: EnvNetworkConfig {
            proxy: "direct".to_owned(),
            insecure_tls: true,
            timeout_ms: 30000,
        },
        services,
        variables,
    };
    workspace::save_environment(root, &env_doc)?;
    let mut created = vec![format!("environments/{env_id}.yaml")];
    if secrets_changed {
        workspace::save_local_secrets(root, &secrets)?;
        created.push("environments/.env.local".to_owned());
    }
    Ok(created)
}

fn import_postman_collection_v21(root: &Path, val: &Value) -> Result<Vec<String>, String> {
    let existing_project = workspace::load_project(root, None).ok();
    let mut imported = Vec::new();

    // Merge collection-level variables into project.yaml globals
    if let Some(vars) = val.get("variable").and_then(Value::as_array) {
        let mut globals = BTreeMap::new();
        for v in vars {
            if v.get("disabled").and_then(Value::as_bool).unwrap_or(false) {
                continue;
            }
            if let Some(k) = v.get("key").and_then(Value::as_str) {
                let k = k.trim();
                if !k.is_empty() {
                    globals.insert(k.to_owned(), value_to_plain_string(v.get("value")));
                }
            }
        }
        let _ = workspace::merge_project_globals(root, &globals);
    }

    let col_name = val
        .pointer("/info/name")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("postman_imported");
    let root_folder = format!("collections/{}", workspace::sanitize_slug(col_name));
    let _ = workspace::save_folder_doc(
        root,
        &FolderDoc {
            rel_path: root_folder.clone(),
            name: col_name.to_owned(),
            description: extract_postman_description(val.pointer("/info/description")),
            order: 50,
            service: "default".to_owned(),
            auth: parse_postman_auth(val.get("auth")),
            headers: Vec::new(),
            ..FolderDoc::default()
        },
    );

    if let Some(items) = val.get("item").and_then(Value::as_array) {
        walk_postman_items(
            root,
            &root_folder,
            items,
            existing_project.as_ref(),
            &mut imported,
        )?;
    }

    Ok(imported)
}

fn walk_postman_items(
    root: &Path,
    folder_rel: &str,
    items: &[Value],
    existing_project: Option<&ProjectData>,
    imported: &mut Vec<String>,
) -> Result<(), String> {
    for (idx, item) in items.iter().enumerate() {
        let item_name = item
            .get("name")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("Untitled")
            .to_owned();

        // Nested folder
        if let Some(children) = item.get("item").and_then(Value::as_array) {
            let child_folder = format!("{folder_rel}/{}", workspace::sanitize_slug(&item_name));
            let _ = workspace::save_folder_doc(
                root,
                &FolderDoc {
                    rel_path: child_folder.clone(),
                    name: item_name,
                    description: extract_postman_description(item.get("description")),
                    order: (idx as i32 + 1) * 10,
                    service: "default".to_owned(),
                    auth: parse_postman_auth(item.get("auth")),
                    headers: Vec::new(),
                    ..FolderDoc::default()
                },
            );
            walk_postman_items(root, &child_folder, children, existing_project, imported)?;
            continue;
        }

        let Some(req) = item.get("request") else {
            continue;
        };

        let method = req
            .get("method")
            .and_then(Value::as_str)
            .unwrap_or("GET")
            .to_ascii_uppercase();
        let (raw_url, mut query) = parse_postman_url(req.get("url"));
        let headers = parse_postman_headers(req.get("header"));
        let auth = parse_postman_auth(req.get("auth"));
        let (body_type, body) = parse_postman_body(req.get("body"));

        // Normalize path vs service
        let (service, clean_path) = split_postman_service_path(&raw_url, &mut query);

        // Detect WS or AI SSE automatically
        let accept_sse = headers.iter().any(|h| {
            h.key.eq_ignore_ascii_case("accept")
                && h.value.to_ascii_lowercase().contains("event-stream")
        });
        let json_stream = serde_json::from_str::<Value>(&body)
            .ok()
            .and_then(|v| v.get("stream").and_then(Value::as_bool))
            .unwrap_or(false);
        let kind = if raw_url.starts_with("ws://") || raw_url.starts_with("wss://") {
            ProtocolKind::Ws
        } else if accept_sse || json_stream {
            ProtocolKind::Aisse
        } else {
            ProtocolKind::Http
        };

        let ext = match kind {
            ProtocolKind::Ws => "ws.yaml",
            ProtocolKind::Aisse => "aisse.yaml",
            _ => "http.yaml",
        };
        let slug = workspace::sanitize_slug(&item_name);
        let rel_path = format!("{folder_rel}/{slug}.{ext}");

        let mut response_schemas = BTreeMap::new();
        let mut imported_cases = Vec::new();

        // Convert Postman saved `response[]` examples -> spec.responses & SavedCases
        if let Some(resps) = item.get("response").and_then(Value::as_array) {
            for (ridx, r) in resps.iter().enumerate() {
                let rname = r
                    .get("name")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("Saved Example")
                    .to_owned();
                let code = r
                    .get("code")
                    .and_then(Value::as_u64)
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| "200".to_owned());
                if let Some(rbody) = r.get("body").and_then(Value::as_str) {
                    if let Ok(parsed) = serde_json::from_str::<Value>(rbody) {
                        let inferred = schema::infer_schema_from_json(&parsed);
                        if let Ok(pretty) = serde_json::to_string_pretty(&inferred) {
                            response_schemas.entry(code).or_insert(pretty);
                        }
                    }
                }
                let orig_req = r.get("originalRequest");
                let case_headers = orig_req
                    .map(|o| parse_postman_headers(o.get("header")))
                    .unwrap_or_default();
                let (_, case_query) = orig_req
                    .map(|o| parse_postman_url(o.get("url")))
                    .unwrap_or_default();
                let (case_type, case_body) = orig_req
                    .and_then(|o| o.get("body"))
                    .map(|b| parse_postman_body(Some(b)))
                    .unwrap_or_else(|| (body_type.clone(), body.clone()));
                imported_cases.push(SavedCase {
                    id: format!("pm_case_{}_{}", ridx + 1, workspace::sanitize_slug(&rname)),
                    name: rname,
                    headers: case_headers,
                    query: case_query,
                    body_type: case_type,
                    body: case_body,
                    ..SavedCase::default()
                });
            }
        }

        // Preserve any existing cases & pipeline when updating an existing endpoint
        let existing = existing_project.and_then(|p| p.endpoints.iter().find(|e| e.rel_path == rel_path));
        let mut merged_cases = existing.map(|e| e.cases.clone()).unwrap_or_default();
        for c in imported_cases {
            if !merged_cases.iter().any(|ec| ec.id == c.id) {
                merged_cases.push(c);
            }
        }

        let desc = extract_postman_description(req.get("description").or_else(|| item.get("description")));
        let body_schema_json = if body_type == "json" {
            serde_json::from_str::<Value>(&body)
                .ok()
                .map(|v| schema::infer_schema_from_json(&v))
                .and_then(|s| serde_json::to_string_pretty(&s).ok())
                .unwrap_or_default()
        } else {
            String::new()
        };

        let endpoint = EndpointDoc {
            rel_path: rel_path.clone(),
            folder_path: folder_rel.to_owned(),
            kind,
            name: item_name,
            status: EndpointStatus::Released,
            tags: vec!["Postman".to_owned()],
            service,
            method,
            path: clean_path,
            description: desc,
            auth,
            headers,
            query,
            body_type,
            body,
            body_schema_json,
            response_schemas,
            pipeline: existing.map(|e| e.pipeline.clone()).unwrap_or_default(),
            cases: merged_cases,
            ai_adapter: if kind == ProtocolKind::Aisse {
                "openai-chat".to_owned()
            } else {
                String::new()
            },
            ..EndpointDoc::default()
        };

        workspace::save_endpoint_spec(root, &endpoint)?;
        imported.push(rel_path);
    }
    Ok(())
}

fn import_apifox_json(root: &Path, val: &Value) -> Result<Vec<String>, String> {
    let existing_project = workspace::load_project(root, None).ok();
    let mut imported = Vec::new();

    // 1. Import schemas (dataSchemas / schemaCollection)
    if let Some(schemas) = val
        .get("dataSchemas")
        .or_else(|| val.get("schemaCollection"))
        .and_then(Value::as_array)
    {
        import_apifox_schema_nodes(root, schemas, &mut imported)?;
    }

    // 2. Import environments
    if let Some(envs) = val.get("environments").and_then(Value::as_array) {
        for env in envs {
            let name = env
                .get("name")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("Apifox Env")
                .to_owned();
            let env_id = workspace::sanitize_slug(&name);
            let mut services = BTreeMap::new();
            if let Some(base) = env.get("baseUrl").and_then(Value::as_str) {
                if !base.trim().is_empty() {
                    services.insert("default".to_owned(), base.trim().to_owned());
                }
            }
            if let Some(base_urls) = env.get("baseUrls").and_then(Value::as_object) {
                for (k, v) in base_urls {
                    if let Some(s) = v.as_str() {
                        if !s.trim().is_empty() {
                            services.insert(k.clone(), s.trim().to_owned());
                        }
                    }
                }
            }
            if !services.contains_key("default") {
                services.insert("default".to_owned(), "http://127.0.0.1:8080".to_owned());
            }
            let mut variables = BTreeMap::new();
            for arr_key in ["parameters", "variables"] {
                if let Some(arr) = env.get(arr_key).and_then(Value::as_array) {
                    for p in arr {
                        if let Some(k) = p
                            .get("name")
                            .or_else(|| p.get("key"))
                            .and_then(Value::as_str)
                        {
                            if !k.trim().is_empty() {
                                variables.insert(
                                    k.trim().to_owned(),
                                    value_to_plain_string(p.get("value")),
                                );
                            }
                        }
                    }
                }
            }
            workspace::save_environment(
                root,
                &EnvironmentDoc {
                    id: env_id.clone(),
                    name,
                    color: "#8b5cf6".to_owned(),
                    network: EnvNetworkConfig {
                        proxy: "direct".to_owned(),
                        insecure_tls: true,
                        timeout_ms: 30000,
                    },
                    services,
                    variables,
                },
            )?;
            imported.push(format!("environments/{env_id}.yaml"));
        }
    }

    // 3. Import apiCollection tree
    if let Some(cols) = val.get("apiCollection").and_then(Value::as_array) {
        walk_apifox_nodes(
            root,
            "collections",
            cols,
            existing_project.as_ref(),
            &mut imported,
        )?;
    }

    Ok(imported)
}

fn import_apifox_schema_nodes(
    root: &Path,
    nodes: &[Value],
    imported: &mut Vec<String>,
) -> Result<(), String> {
    for node in nodes {
        if let Some(items) = node.get("items").and_then(Value::as_array) {
            import_apifox_schema_nodes(root, items, imported)?;
        }
        let schema_obj = node
            .get("schema")
            .and_then(|s| s.get("jsonSchema").or(Some(s)))
            .or_else(|| node.get("jsonSchema"));
        if let Some(schema_val) = schema_obj {
            if schema_val.is_object() {
                let name = node
                    .get("name")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("ApifoxModel")
                    .to_owned();
                let rel = workspace::save_schema(
                    root,
                    &SchemaDoc {
                        rel_path: format!("schemas/{}.schema.yaml", workspace::sanitize_slug(&name)),
                        name,
                        description: node
                            .get("description")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_owned(),
                        schema_json: serde_json::to_string_pretty(schema_val)
                            .unwrap_or_else(|_| "{}".to_owned()),
                    },
                )?;
                imported.push(rel);
            }
        }
    }
    Ok(())
}

fn walk_apifox_nodes(
    root: &Path,
    folder_rel: &str,
    nodes: &[Value],
    existing_project: Option<&ProjectData>,
    imported: &mut Vec<String>,
) -> Result<(), String> {
    for (idx, node) in nodes.iter().enumerate() {
        let name = node
            .get("name")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("Apifox Item")
            .to_owned();

        // API node (`api` object)
        if let Some(api) = node.get("api") {
            let method = api
                .get("method")
                .and_then(Value::as_str)
                .unwrap_or("GET")
                .to_ascii_uppercase();
            let path = api
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or("/")
                .to_owned();
            let desc = api
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();

            let mut query = Vec::new();
            if let Some(qs) = api.pointer("/parameters/query").and_then(Value::as_array) {
                for q in qs {
                    let key = q.get("name").and_then(Value::as_str).unwrap_or("").to_owned();
                    if key.is_empty() {
                        continue;
                    }
                    query.push(KvParam {
                        key,
                        value: value_to_plain_string(q.get("example")),
                        enabled: q.get("enable").and_then(Value::as_bool).unwrap_or(true),
                        param_type: q
                            .get("type")
                            .and_then(Value::as_str)
                            .unwrap_or("string")
                            .to_owned(),
                        required: q.get("required").and_then(Value::as_bool).unwrap_or(false),
                        description: q
                            .get("description")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_owned(),
                        example: value_to_plain_string(q.get("example")),
                        enum_values: Vec::new(),
                    });
                }
            }

            let mut headers = Vec::new();
            if let Some(hs) = api.pointer("/parameters/header").and_then(Value::as_array) {
                for h in hs {
                    let key = h.get("name").and_then(Value::as_str).unwrap_or("").to_owned();
                    if key.is_empty() {
                        continue;
                    }
                    headers.push(KvParam {
                        key,
                        value: value_to_plain_string(h.get("example")),
                        enabled: h.get("enable").and_then(Value::as_bool).unwrap_or(true),
                        param_type: "string".to_owned(),
                        required: h.get("required").and_then(Value::as_bool).unwrap_or(false),
                        description: h
                            .get("description")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_owned(),
                        example: value_to_plain_string(h.get("example")),
                        enum_values: Vec::new(),
                    });
                }
            }

            let body = api
                .pointer("/requestBody/example")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned)
                .unwrap_or_default();
            let body_schema_json = api
                .pointer("/requestBody/jsonSchema")
                .and_then(|s| serde_json::to_string_pretty(s).ok())
                .unwrap_or_default();

            let mut response_schemas = BTreeMap::new();
            if let Some(resps) = api.get("responses").and_then(Value::as_array) {
                for r in resps {
                    let code = r
                        .get("code")
                        .and_then(Value::as_u64)
                        .map(|c| c.to_string())
                        .unwrap_or_else(|| "200".to_owned());
                    if let Some(s) = r.get("jsonSchema") {
                        if let Ok(pretty) = serde_json::to_string_pretty(s) {
                            response_schemas.insert(code, pretty);
                        }
                    }
                }
            }

            let target_folder = if folder_rel == "collections" {
                "collections/apifox".to_owned()
            } else {
                folder_rel.to_owned()
            };
            let slug = workspace::sanitize_slug(&name);
            let rel_path = format!("{target_folder}/{slug}.http.yaml");

            let existing = existing_project
                .and_then(|p| p.endpoints.iter().find(|e| e.rel_path == rel_path));
            let mut cases = existing.map(|e| e.cases.clone()).unwrap_or_default();
            if let Some(api_cases) = api.get("cases").and_then(Value::as_array) {
                for (cidx, c) in api_cases.iter().enumerate() {
                    let cname = c
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("Apifox Case")
                        .to_owned();
                    let cid = format!("apifox_{}_{}", cidx + 1, workspace::sanitize_slug(&cname));
                    if !cases.iter().any(|ec| ec.id == cid) {
                        cases.push(SavedCase {
                            id: cid,
                            name: cname,
                            body: c
                                .pointer("/requestBody/data")
                                .and_then(Value::as_str)
                                .unwrap_or(&body)
                                .to_owned(),
                            ..SavedCase::default()
                        });
                    }
                }
            }

            let endpoint = EndpointDoc {
                rel_path: rel_path.clone(),
                folder_path: target_folder,
                kind: ProtocolKind::Http,
                name,
                status: EndpointStatus::Released,
                tags: vec!["Apifox".to_owned()],
                service: "default".to_owned(),
                method,
                path,
                description: desc,
                auth: AuthConfig {
                    auth_type: "inherit".to_owned(),
                    ..AuthConfig::default()
                },
                headers,
                query,
                body_type: "json".to_owned(),
                body,
                body_schema_json,
                response_schemas,
                pipeline: existing.map(|e| e.pipeline.clone()).unwrap_or_default(),
                cases,
                ..EndpointDoc::default()
            };
            workspace::save_endpoint_spec(root, &endpoint)?;
            imported.push(rel_path);
            continue;
        }

        // Folder node (`items` array)
        if let Some(items) = node.get("items").and_then(Value::as_array) {
            let child_folder = format!("{folder_rel}/{}", workspace::sanitize_slug(&name));
            let _ = workspace::save_folder_doc(
                root,
                &FolderDoc {
                    rel_path: child_folder.clone(),
                    name,
                    description: node
                        .get("description")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_owned(),
                    order: (idx as i32 + 1) * 10,
                    service: "default".to_owned(),
                    auth: AuthConfig {
                        auth_type: "inherit".to_owned(),
                        ..AuthConfig::default()
                    },
                    headers: Vec::new(),
                    ..FolderDoc::default()
                },
            );
            walk_apifox_nodes(root, &child_folder, items, existing_project, imported)?;
        }
    }
    Ok(())
}

fn value_to_plain_string(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        _ => String::new(),
    }
}

fn extract_postman_description(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Object(obj)) => obj
            .get("content")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned(),
        _ => String::new(),
    }
}

fn parse_postman_url(v: Option<&Value>) -> (String, Vec<KvParam>) {
    match v {
        Some(Value::String(s)) => (s.clone(), Vec::new()),
        Some(Value::Object(obj)) => {
            let raw = obj
                .get("raw")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            let mut query = Vec::new();
            if let Some(qarr) = obj.get("query").and_then(Value::as_array) {
                for q in qarr {
                    let key = q.get("key").and_then(Value::as_str).unwrap_or("").to_owned();
                    if key.is_empty() {
                        continue;
                    }
                    let disabled = q.get("disabled").and_then(Value::as_bool).unwrap_or(false);
                    query.push(KvParam {
                        key,
                        value: value_to_plain_string(q.get("value")),
                        enabled: !disabled,
                        param_type: "string".to_owned(),
                        required: !disabled,
                        description: extract_postman_description(q.get("description")),
                        example: value_to_plain_string(q.get("value")),
                        enum_values: Vec::new(),
                    });
                }
            }
            (raw, query)
        }
        _ => (String::new(), Vec::new()),
    }
}

fn split_postman_service_path(raw_url: &str, query: &mut Vec<KvParam>) -> (String, String) {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return ("default".to_owned(), "/".to_owned());
    }
    // Strip query portion from raw URL (extract into `query` if not already parsed)
    let (without_q, q_part) = match trimmed.split_once('?') {
        Some((l, r)) => (l, Some(r)),
        None => (trimmed, None),
    };
    if query.is_empty() {
        if let Some(qs) = q_part {
            for pair in qs.split('&') {
                if let Some((k, v)) = pair.split_once('=') {
                    if !k.trim().is_empty() {
                        query.push(KvParam::simple(k.trim(), v.trim()));
                    }
                }
            }
        }
    }
    // If URL begins with `{{baseUrl}}/path` or `{{host}}/path`, bind to `default` service
    for prefix in ["{{baseUrl}}", "{{base_url}}", "{{host}}", "{{BASE_URL}}"] {
        if let Some(rest) = without_q.strip_prefix(prefix) {
            let p = if rest.starts_with('/') {
                rest.to_owned()
            } else {
                format!("/{rest}")
            };
            return ("default".to_owned(), p);
        }
    }
    (String::new(), without_q.to_owned())
}

fn parse_postman_headers(v: Option<&Value>) -> Vec<KvParam> {
    let mut out = Vec::new();
    let Some(arr) = v.and_then(Value::as_array) else {
        return out;
    };
    for h in arr {
        let key = h.get("key").and_then(Value::as_str).unwrap_or("").to_owned();
        if key.is_empty() {
            continue;
        }
        let disabled = h.get("disabled").and_then(Value::as_bool).unwrap_or(false);
        out.push(KvParam {
            key,
            value: value_to_plain_string(h.get("value")),
            enabled: !disabled,
            param_type: "string".to_owned(),
            required: !disabled,
            description: extract_postman_description(h.get("description")),
            example: value_to_plain_string(h.get("value")),
            enum_values: Vec::new(),
        });
    }
    out
}

fn parse_postman_auth(v: Option<&Value>) -> AuthConfig {
    let Some(obj) = v.and_then(Value::as_object) else {
        return AuthConfig {
            auth_type: "inherit".to_owned(),
            ..AuthConfig::default()
        };
    };
    let kind = obj
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("inherit")
        .to_ascii_lowercase();

    let find_kv = |section: &str, key: &str| -> String {
        obj.get(section)
            .and_then(Value::as_array)
            .and_then(|arr| {
                arr.iter().find(|it| {
                    it.get("key")
                        .and_then(Value::as_str)
                        .is_some_and(|k| k == key)
                })
            })
            .map(|it| value_to_plain_string(it.get("value")))
            .unwrap_or_default()
    };

    match kind.as_str() {
        "bearer" => AuthConfig {
            auth_type: "bearer".to_owned(),
            token: find_kv("bearer", "token"),
            ..AuthConfig::default()
        },
        "basic" => AuthConfig {
            auth_type: "basic".to_owned(),
            username: find_kv("basic", "username"),
            password: find_kv("basic", "password"),
            ..AuthConfig::default()
        },
        "apikey" => AuthConfig {
            auth_type: "apikey".to_owned(),
            api_key_name: find_kv("apikey", "key"),
            api_key_value: find_kv("apikey", "value"),
            api_key_in: {
                let loc = find_kv("apikey", "in");
                if loc.is_empty() {
                    "header".to_owned()
                } else {
                    loc
                }
            },
            ..AuthConfig::default()
        },
        "noauth" => AuthConfig {
            auth_type: "none".to_owned(),
            ..AuthConfig::default()
        },
        _ => AuthConfig {
            auth_type: "inherit".to_owned(),
            ..AuthConfig::default()
        },
    }
}

// Imported file paths are untrusted. Keep the field but require a fresh picker selection.
fn import_form_field(key: &str, value: &str, enabled: bool, file: bool) -> Value {
    if file {
        json!({"key": key, "enabled": enabled, "value": "", "file": {"name":"","base64":"","size":0,"type":""}})
    } else {
        json!({"key": key, "enabled": enabled, "value": value})
    }
}

fn parse_postman_body(v: Option<&Value>) -> (String, String) {
    let Some(obj) = v else {
        return ("none".into(), String::new());
    };
    let mode = obj.get("mode").and_then(Value::as_str).unwrap_or("raw");
    match mode {
        "raw" => {
            let raw = obj["raw"].as_str().unwrap_or("");
            let language = obj.pointer("/options/raw/language").and_then(Value::as_str);
            let kind = match language {
                Some("json") => "json",
                Some("xml") => "xml",
                Some(_) => "text",
                None if raw.trim_start().starts_with(['{', '[']) => "json",
                None if raw.trim_start().starts_with('<') => "xml",
                _ => "text",
            };
            let body = if kind == "json" {
                serde_json::from_str::<Value>(raw)
                    .and_then(|j| serde_json::to_string_pretty(&j))
                    .unwrap_or_else(|_| raw.to_owned())
            } else {
                raw.to_owned()
            };
            (kind.into(), body)
        }
        "graphql" => ("graphql".into(), obj["graphql"].to_string()),
        "file" => ("binary".into(), String::new()),
        "urlencoded" | "formdata" => {
            let kind = if mode == "formdata" { "form-data" } else { "x-www-form-urlencoded" };
            let mut rows = Vec::new();
            if let Some(items) = obj[mode].as_array() {
                for item in items {
                    if let Some(key) = item["key"].as_str() {
                        rows.push(import_form_field(
                            key, &value_to_plain_string(item.get("value")),
                            item["disabled"] != true, mode == "formdata" && item["type"] == "file",
                        ));
                    }
                }
            }
            (kind.into(), Value::Array(rows).to_string())
        }
        _ => ("none".into(), String::new()),
    }
}

// ---------------------------------------------------------------------------
// Phase 4: OpenAPI 3.1.0 YAML Exporter
// ---------------------------------------------------------------------------

/// Exports the full multi-protocol project specification as an OpenAPI 3.1.0 YAML document.
pub fn export_openapi_doc(project: &ProjectData) -> String {
    let mut servers = Vec::new();
    for env in &project.environments {
        if let Some(url) = env.services.get("default") {
            if !url.trim().is_empty() {
                servers.push(json!({
                    "url": url,
                    "description": format!("{} ({})", env.name, env.id),
                }));
            }
        }
    }

    let mut paths_map = JsonMap::new();
    let mut streams_ext = Vec::new();

    for ep in &project.endpoints {
        if !matches!(ep.kind, ProtocolKind::Http | ProtocolKind::Aisse) {
            streams_ext.push(json!({
                "protocol": ep.kind.as_str(),
                "name": ep.name,
                "service": ep.service,
                "path": ep.path,
                "description": ep.description,
                "grpc": if ep.kind == ProtocolKind::Grpc {
                    json!({
                        "service": ep.grpc_service,
                        "method": ep.grpc_method,
                        "callType": ep.grpc_call_type,
                    })
                } else {
                    Value::Null
                },
                "mcpTools": if ep.kind == ProtocolKind::Mcp {
                    serde_json::to_value(&ep.mcp_tools_snapshot).unwrap_or(Value::Null)
                } else {
                    Value::Null
                },
            }));
            continue;
        }

        let norm_path = normalize_openapi_path(&ep.path);
        let method_key = if ep.method.trim().is_empty() {
            "get".to_owned()
        } else {
            ep.method.to_ascii_lowercase()
        };

        let mut parameters = Vec::new();
        for q in &ep.query {
            if q.key.trim().is_empty() {
                continue;
            }
            let mut schema_obj = JsonMap::new();
            schema_obj.insert(
                "type".to_owned(),
                Value::String(if q.param_type == "enum" || q.param_type.is_empty() {
                    "string".to_owned()
                } else {
                    q.param_type.clone()
                }),
            );
            if !q.enum_values.is_empty() {
                schema_obj.insert(
                    "enum".to_owned(),
                    Value::Array(q.enum_values.iter().cloned().map(Value::String).collect()),
                );
            }
            parameters.push(json!({
                "name": q.key,
                "in": "query",
                "required": q.required,
                "description": q.description,
                "schema": Value::Object(schema_obj),
            }));
        }
        for h in &ep.headers {
            if h.key.trim().is_empty() {
                continue;
            }
            parameters.push(json!({
                "name": h.key,
                "in": "header",
                "required": h.required,
                "description": h.description,
                "schema": { "type": "string" },
            }));
        }

        let mut op = JsonMap::new();
        op.insert("summary".to_owned(), Value::String(ep.name.clone()));
        if !ep.description.trim().is_empty() {
            op.insert(
                "description".to_owned(),
                Value::String(ep.description.trim().to_owned()),
            );
        }
        if !ep.tags.is_empty() {
            op.insert(
                "tags".to_owned(),
                Value::Array(ep.tags.iter().cloned().map(Value::String).collect()),
            );
        }
        if !parameters.is_empty() {
            op.insert("parameters".to_owned(), Value::Array(parameters));
        }

        let content_type = media_type(&ep.body_type);
        if !content_type.is_empty() && (!ep.body.is_empty() || !ep.body_schema_json.is_empty()
            || !matches!(ep.body_type.as_str(), "" | "json"))
        {
            let example = body::example(ep);
            let body_schema = match ep.body_type.as_str() {
                "binary" => json!({"type": "string", "format": "binary"}),
                "text" | "xml" => json!({"type": "string"}),
                _ => serde_json::from_str::<Value>(&ep.body_schema_json)
                    .ok()
                    .map(rewrite_local_schema_refs)
                    .or_else(|| example.as_ref().map(schema::infer_schema_from_json))
                    .unwrap_or_else(|| json!({ "type": "object" })),
            };
            let mut media = JsonMap::new();
            media.insert("schema".to_owned(), body_schema);
            if let Some(example_val) = example {
                media.insert("example".to_owned(), example_val);
            }
            op.insert(
                "requestBody".to_owned(),
                json!({
                    "required": true,
                    "content": {
                        content_type: Value::Object(media),
                    }
                }),
            );
        }

        let mut responses = JsonMap::new();
        if ep.responses_empty_check() {
            let media_type = if ep.kind == ProtocolKind::Aisse {
                "text/event-stream"
            } else {
                "application/json"
            };
            responses.insert(
                "200".to_owned(),
                json!({
                    "description": "OK",
                    "content": { media_type: { "schema": { "type": "object" } } }
                }),
            );
        } else {
            for (code, raw_schema) in &ep.response_schemas {
                let parsed = serde_json::from_str::<Value>(raw_schema)
                    .map(rewrite_local_schema_refs)
                    .unwrap_or_else(|_| json!({ "type": "object" }));
                responses.insert(
                    code.clone(),
                    json!({
                        "description": format!("HTTP {code} response"),
                        "content": {
                            "application/json": { "schema": parsed }
                        }
                    }),
                );
            }
        }
        op.insert("responses".to_owned(), Value::Object(responses));
        if ep.kind == ProtocolKind::Aisse {
            op.insert("x-wiredeck-protocol".to_owned(), Value::String("aisse".to_owned()));
            op.insert(
                "x-wiredeck-ai-adapter".to_owned(),
                Value::String(ep.ai_adapter.clone()),
            );
        }

        let entry = paths_map
            .entry(norm_path)
            .or_insert_with(|| Value::Object(JsonMap::new()));
        if let Some(obj) = entry.as_object_mut() {
            obj.insert(method_key, Value::Object(op));
        }
    }

    let mut comp_schemas = JsonMap::new();
    for s in &project.schemas {
        let parsed = serde_json::from_str::<Value>(&s.schema_json)
            .unwrap_or_else(|_| json!({ "type": "object" }));
        comp_schemas.insert(s.name.clone(), parsed);
    }

    let openapi_version = if project.version.trim().is_empty() {
        "1.0.0"
    } else {
        project.version.trim()
    };
    let mut root = JsonMap::new();
    root.insert("openapi".to_owned(), Value::String("3.1.0".to_owned()));
    root.insert(
        "info".to_owned(),
        json!({
            "title": project.name,
            "description": project.description,
            "version": openapi_version,
        }),
    );
    if !servers.is_empty() {
        root.insert("servers".to_owned(), Value::Array(servers));
    }
    root.insert("paths".to_owned(), Value::Object(paths_map));
    root.insert(
        "components".to_owned(),
        json!({
            "schemas": Value::Object(comp_schemas),
            "securitySchemes": {
                "bearerAuth": {
                    "type": "http",
                    "scheme": "bearer"
                }
            }
        }),
    );
    if !streams_ext.is_empty() {
        root.insert("x-wiredeck-streams".to_owned(), Value::Array(streams_ext));
    }

    serde_yaml_ng::to_string(&Value::Object(root)).unwrap_or_else(|_| "openapi: 3.1.0\n".to_owned())
}

trait EndpointResponsesExt {
    fn responses_empty_check(&self) -> bool;
}

impl EndpointResponsesExt for EndpointDoc {
    fn responses_empty_check(&self) -> bool {
        self.response_schemas.is_empty()
    }
}

fn normalize_openapi_path(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Ok(parsed) = Url::parse(trimmed) {
        let p = parsed.path();
        if p.is_empty() {
            return "/".to_owned();
        }
        return p.to_owned();
    }
    let clean = trimmed.split('?').next().unwrap_or(trimmed);
    if clean.starts_with('/') {
        clean.to_owned()
    } else {
        format!("/{clean}")
    }
}

fn rewrite_local_schema_refs(val: Value) -> Value {
    match val {
        Value::Object(mut obj) => {
            if let Some(Value::String(ref_str)) = obj.get("$ref").cloned() {
                if ref_str.ends_with(".schema.yaml") {
                    let name = ref_str
                        .rsplit('/')
                        .next()
                        .unwrap_or(&ref_str)
                        .trim_end_matches(".schema.yaml");
                    obj.insert(
                        "$ref".to_owned(),
                        Value::String(format!("#/components/schemas/{name}")),
                    );
                }
            }
            for (_, v) in obj.iter_mut() {
                let taken = std::mem::replace(v, Value::Null);
                *v = rewrite_local_schema_refs(taken);
            }
            Value::Object(obj)
        }
        Value::Array(arr) => Value::Array(arr.into_iter().map(rewrite_local_schema_refs).collect()),
        other => other,
    }
}

// ---------------------------------------------------------------------------
// Phase 4: Offline Single-File Interactive HTML Documentation Exporter
// ---------------------------------------------------------------------------

/// Exports a self-contained, zero-CDN, searchable single-file interactive HTML documentation page.
pub fn export_html_doc(project: &ProjectData) -> String {
    let active_env = if project.active_environment.is_empty() {
        project
            .environments
            .first()
            .map(|e| e.id.as_str())
            .unwrap_or("staging")
    } else {
        project.active_environment.as_str()
    };

    let mut sidebar_items = String::new();
    let mut sections_html = String::new();

    for (idx, ep) in project.endpoints.iter().enumerate() {
        let anchor = format!("ep-{idx}");
        let (badge_text, badge_cls) = match ep.kind {
            ProtocolKind::Http => (
                if ep.method.is_empty() {
                    "GET"
                } else {
                    ep.method.as_str()
                },
                "b-http",
            ),
            ProtocolKind::Ws => ("WS", "b-ws"),
            ProtocolKind::Aisse => ("AI SSE", "b-sse"),
            ProtocolKind::Mcp => ("MCP", "b-mcp"),
            ProtocolKind::Grpc => ("gRPC", "b-grpc"),
        };

        let search_key = escape_html(&format!(
            "{} {} {} {}",
            ep.name,
            ep.path,
            ep.kind.as_str(),
            ep.tags.join(" ")
        ))
        .to_ascii_lowercase();

        sidebar_items.push_str(&format!(
            r##"<a class="nav-item" href="#{anchor}" data-q="{search_key}"><span class="badge {badge_cls}">{}</span><span class="nav-title">{}</span></a>"##,
            escape_html(badge_text),
            escape_html(&ep.name)
        ));

        let target_label = match ep.kind {
            ProtocolKind::Grpc => format!("{}/{}", ep.grpc_service, ep.grpc_method),
            ProtocolKind::Mcp => {
                if ep.mcp_transport_type == "stdio" {
                    format!("{} {}", ep.mcp_command, ep.mcp_args.join(" "))
                } else {
                    ep.mcp_url.clone()
                }
            }
            _ => {
                if ep.service.is_empty() {
                    ep.path.clone()
                } else {
                    format!("[{}] {}", ep.service, ep.path)
                }
            }
        };

        let mut card = format!(
            r#"<section class="card" id="{anchor}" data-q="{search_key}">
  <div class="card-head">
    <span class="badge {badge_cls}">{}</span>
    <h2>{}</h2>
    <span class="status">{}</span>
  </div>
  <div class="target"><code>{}</code></div>"#,
            escape_html(badge_text),
            escape_html(&ep.name),
            escape_html(ep.status.as_str()),
            escape_html(&target_label)
        );

        if !ep.description.trim().is_empty() {
            card.push_str(&format!(
                r#"<p class="desc">{}</p>"#,
                escape_html(ep.description.trim()).replace('\n', "<br/>")
            ));
        }

        if !ep.query.is_empty() || !ep.headers.is_empty() {
            card.push_str("<h3>请求参数与 Headers</h3><table><thead><tr><th>位置</th><th>参数名</th><th>类型</th><th>必填</th><th>说明</th></tr></thead><tbody>");
            for q in &ep.query {
                card.push_str(&format!(
                    "<tr><td>Query</td><td><code>{}</code></td><td>{}</td><td>{}</td><td>{}</td></tr>",
                    escape_html(&q.key),
                    escape_html(&q.param_type),
                    if q.required { "是" } else { "否" },
                    escape_html(&q.description)
                ));
            }
            for h in &ep.headers {
                card.push_str(&format!(
                    "<tr><td>Header</td><td><code>{}</code></td><td>{}</td><td>{}</td><td>{}</td></tr>",
                    escape_html(&h.key),
                    escape_html(&h.param_type),
                    if h.required { "是" } else { "否" },
                    escape_html(&h.description)
                ));
            }
            card.push_str("</tbody></table>");
        }

        if let Some(example) = display_example(ep) {
            card.push_str(&format!(
                "<h3>请求示例</h3><pre><code>{}</code></pre>",
                escape_html(&example)
            ));
        }

        if ep.kind == ProtocolKind::Ws && !ep.ws_events.is_empty() {
            card.push_str("<h3>WebSocket 收发事件字典</h3><table><thead><tr><th>方向</th><th>事件名</th><th>匹配规则</th><th>示例载荷</th></tr></thead><tbody>");
            for ev in &ep.ws_events {
                let dir_label = if ev.direction == "receive" { "接收" } else { "发送" };
                let match_cell = if ev.match_expr.is_empty() {
                    "-".to_owned()
                } else {
                    format!("<code>{}</code>", escape_html(&ev.match_expr))
                };
                card.push_str(&format!(
                    "<tr><td>{dir_label}</td><td>{}</td><td>{match_cell}</td><td><code>{}</code></td></tr>",
                    escape_html(&ev.name),
                    escape_html(ev.example.trim())
                ));
            }
            card.push_str("</tbody></table>");
        }

        if ep.kind == ProtocolKind::Mcp && !ep.mcp_tools_snapshot.is_empty() {
            card.push_str("<h3>MCP Tools 离线文档快照</h3><table><thead><tr><th>工具名</th><th>说明</th><th>Input Schema</th></tr></thead><tbody>");
            for t in &ep.mcp_tools_snapshot {
                card.push_str(&format!(
                    "<tr><td><code>{}</code></td><td>{}</td><td><code>{}</code></td></tr>",
                    escape_html(&t.name),
                    escape_html(&t.description),
                    escape_html(&t.input_schema_json)
                ));
            }
            card.push_str("</tbody></table>");
        }

        if matches!(ep.kind, ProtocolKind::Http | ProtocolKind::Aisse | ProtocolKind::Grpc)
            && !matches!(ep.body_type.as_str(), "binary" | "form-data" | "formdata")
        {
            let lang = if ep.kind == ProtocolKind::Grpc {
                "grpcurl"
            } else {
                "curl"
            };
            let snippet = generate_code(ep, project, active_env, lang);
            card.push_str(&format!(
                r#"<div class="code-row"><h3>快捷调用 ({lang})</h3><button class="copy-btn" onclick="copyCode(this)">复制</button></div><pre class="snippet"><code>{}</code></pre>"#,
                escape_html(&snippet)
            ));
        }

        card.push_str("</section>\n");
        sections_html.push_str(&card);
    }

    let mut env_rows = String::new();
    for env in &project.environments {
        let svcs: Vec<String> = env
            .services
            .iter()
            .map(|(k, v)| format!("<code>{}</code>: {}", escape_html(k), escape_html(v)))
            .collect();
        env_rows.push_str(&format!(
            "<tr><td><strong>{}</strong> (<code>{}</code>)</td><td>{}</td></tr>",
            escape_html(&env.name),
            escape_html(&env.id),
            svcs.join("<br/>")
        ));
    }

    let mut schema_cards = String::new();
    for s in &project.schemas {
        schema_cards.push_str(&format!(
            r#"<section class="card"><h3>Model: <code>{}</code></h3><p class="desc">{}</p><pre><code>{}</code></pre></section>"#,
            escape_html(&s.name),
            escape_html(&s.description),
            escape_html(&s.schema_json)
        ));
    }

    format!(
        r#"<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>{title} — Wiredeck API 文档</title>
<style>
:root {{ --bg:#0f172a; --card:#1e293b; --fg:#f1f5f9; --muted:#94a3b8; --border:#334155; --accent:#38bdf8; }}
@media (prefers-color-scheme: light) {{ :root {{ --bg:#f8fafc; --card:#ffffff; --fg:#0f172a; --muted:#475569; --border:#e2e8f0; --accent:#2563eb; }} }}
* {{ box-sizing:border-box; }}
body {{ margin:0; font-family:ui-sans-serif,system-ui,-apple-system,sans-serif; background:var(--bg); color:var(--fg); display:flex; min-height:100vh; }}
aside {{ width:280px; border-right:1px solid var(--border); padding:16px; position:sticky; top:0; height:100vh; overflow:auto; flex-shrink:0; }}
main {{ flex:1; padding:24px 32px; max-width:1040px; }}
h1 {{ font-size:18px; margin:0 0 6px; }}
h2 {{ font-size:17px; margin:0; }}
h3 {{ font-size:13px; color:var(--muted); margin:16px 0 8px; text-transform:uppercase; letter-spacing:.03em; }}
.search {{ width:100%; padding:8px 10px; border-radius:6px; border:1px solid var(--border); background:var(--card); color:var(--fg); margin:10px 0 14px; font-size:13px; }}
.nav-item {{ display:flex; align-items:center; gap:8px; padding:7px 8px; border-radius:6px; color:var(--fg); text-decoration:none; font-size:13px; margin-bottom:2px; }}
.nav-item:hover {{ background:var(--card); }}
.nav-title {{ overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }}
.card {{ background:var(--card); border:1px solid var(--border); border-radius:10px; padding:18px 20px; margin-bottom:18px; }}
.card-head {{ display:flex; align-items:center; gap:10px; margin-bottom:10px; }}
.status {{ margin-left:auto; font-size:11px; padding:2px 8px; border-radius:999px; border:1px solid var(--border); color:var(--muted); }}
.target {{ font-family:ui-monospace,SFMono-Regular,monospace; font-size:13px; color:var(--accent); margin-bottom:10px; }}
.desc {{ font-size:13px; color:var(--muted); line-height:1.6; }}
.badge {{ font-family:ui-monospace,monospace; font-size:10px; font-weight:700; padding:2px 6px; border-radius:4px; }}
.b-http {{ background:#f59e0b26; color:#f59e0b; }}
.b-ws {{ background:#0ea5e926; color:#0ea5e9; }}
.b-sse {{ background:#a855f726; color:#a855f7; }}
.b-mcp {{ background:#ec489926; color:#ec4899; }}
.b-grpc {{ background:#06b6d426; color:#06b6d4; }}
table {{ width:100%; border-collapse:collapse; font-size:12.5px; margin-top:6px; }}
th,td {{ border:1px solid var(--border); padding:7px 10px; text-align:left; vertical-align:top; }}
th {{ color:var(--muted); font-weight:600; }}
pre {{ background:var(--bg); border:1px solid var(--border); border-radius:8px; padding:12px; overflow:auto; font-size:12px; line-height:1.5; }}
code {{ font-family:ui-monospace,SFMono-Regular,monospace; }}
.code-row {{ display:flex; align-items:center; justify-content:space-between; }}
.copy-btn {{ background:var(--bg); color:var(--fg); border:1px solid var(--border); border-radius:6px; padding:4px 10px; cursor:pointer; font-size:12px; }}
</style>
</head>
<body>
<aside>
  <h1>{title}</h1>
  <div class="desc">{desc}</div>
  <input id="q" class="search" placeholder="搜索接口名称、路径、协议..." oninput="filterNav(this.value)"/>
  <nav id="nav">{sidebar_items}</nav>
</aside>
<main>
  <section class="card">
    <h2>多环境与服务地址 (Environments)</h2>
    <table><thead><tr><th>环境</th><th>多前置服务 (Services)</th></tr></thead><tbody>{env_rows}</tbody></table>
  </section>
  {sections_html}
  {schema_cards}
</main>
<script>
function filterNav(v){{
  var q=(v||'').trim().toLowerCase();
  document.querySelectorAll('#nav .nav-item, main section[data-q]').forEach(function(el){{
    var hay=el.getAttribute('data-q')||'';
    el.style.display=!q||hay.indexOf(q)>=0?'':'none';
  }});
}}
function copyCode(btn){{
  var pre=btn.parentElement.nextElementSibling;
  if(!pre)return;
  navigator.clipboard&&navigator.clipboard.writeText(pre.innerText).then(function(){{
    btn.textContent='已复制';setTimeout(function(){{btn.textContent='复制';}},1500);
  }});
}}
</script>
</body>
</html>"#,
        title = escape_html(&project.name),
        desc = escape_html(&project.description),
        sidebar_items = sidebar_items,
        env_rows = env_rows,
        sections_html = sections_html,
        schema_cards = schema_cards,
    )
}

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}
