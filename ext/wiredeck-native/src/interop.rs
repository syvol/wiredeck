//! Interoperability: cURL parser, Claude/Cursor `mcpServers` JSON importer,
//! OpenAPI 3.0/3.1 non-destructive sync importer, multi-language code generation,
//! and Markdown documentation export.

use std::{collections::BTreeMap, path::Path};

use serde_json::Value;
use url::Url;

use crate::{
    env::{
        interpolate, merge_prompt_vars, resolve_effective_headers_and_auth, resolve_endpoint_url,
        resolve_variables,
    },
    model::{
        AuthConfig, EndpointDoc, EndpointStatus, KvParam, ProjectData, ProtocolKind, SchemaDoc,
    },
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
            "-d" | "--data" | "--data-raw" | "--data-binary" | "--data-ascii" => {
                if let Some(d) = tokens.get(i + 1) {
                    body_parts.push(d.clone());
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

    let body = body_parts.join("&");
    if method.is_empty() {
        method = if body.is_empty() {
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

    let pretty_body = serde_json::from_str::<Value>(&body)
        .and_then(|v| serde_json::to_string_pretty(&v))
        .unwrap_or(body);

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
        body_type: if pretty_body.trim_start().starts_with('{')
            || pretty_body.trim_start().starts_with('[')
        {
            "json".to_owned()
        } else {
            "text".to_owned()
        },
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
                    "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS"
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

                let body_schema_json = op
                    .pointer("/requestBody/content/application~1json/schema")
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
                    body_type: "json".to_owned(),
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
    let (headers, _) = resolve_effective_headers_and_auth(endpoint, project, &vars);
    let body = interpolate(&endpoint.body, &vars);

    if endpoint.kind == ProtocolKind::Grpc || lang == "grpcurl" {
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

    match lang.to_ascii_lowercase().as_str() {
        "curl" => {
            let mut lines = vec![format!("curl -X {} '{url}' \\", endpoint.method)];
            for (k, v) in &headers {
                lines.push(format!("  -H '{k}: {v}' \\"));
            }
            if !body.trim().is_empty() {
                if !headers
                    .iter()
                    .any(|(k, _)| k.eq_ignore_ascii_case("content-type"))
                {
                    lines.push("  -H 'Content-Type: application/json' \\".to_owned());
                }
                let escaped = body.replace('\'', "'\\''");
                lines.push(format!("  -d '{escaped}'"));
            } else if let Some(last) = lines.last_mut() {
                if last.ends_with(" \\") {
                    last.truncate(last.len() - 2);
                }
            }
            lines.join("\n")
        }
        "rust" => {
            let mut out = String::from("let client = reqwest::Client::new();\n");
            out.push_str(&format!(
                "let res = client.{}(\"{url}\")\n",
                endpoint.method.to_ascii_lowercase()
            ));
            for (k, v) in &headers {
                out.push_str(&format!("    .header(\"{k}\", \"{}\")\n", v.replace('"', "\\\"")));
            }
            if !body.trim().is_empty() {
                out.push_str(&format!("    .body(r#\"{body}\"#)\n"));
            }
            out.push_str("    .send()\n    .await?;\nprintln!(\"{}\", res.text().await?);");
            out
        }
        "typescript" | "ts" | "fetch" => {
            let mut h_lines = String::new();
            for (k, v) in &headers {
                h_lines.push_str(&format!("    \"{k}\": \"{}\",\n", v.replace('"', "\\\"")));
            }
            if !body.trim().is_empty() && !h_lines.to_ascii_lowercase().contains("content-type") {
                h_lines.push_str("    \"Content-Type\": \"application/json\",\n");
            }
            let body_prop = if body.trim().is_empty() {
                String::new()
            } else {
                format!("  body: JSON.stringify({body}),\n")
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
            let data_arg = if body.trim().is_empty() {
                String::new()
            } else {
                format!(",\n    content=r'''{body}'''")
            };
            format!(
                "import httpx\n\nheaders = {{\n{h_lines}}}\nresp = httpx.request(\"{}\", \"{url}\", headers=headers{data_arg})\nprint(resp.status_code, resp.text)",
                endpoint.method
            )
        }
        "go" => {
            let body_var = if body.trim().is_empty() {
                "nil".to_owned()
            } else {
                format!("strings.NewReader(`{body}`)")
            };
            let mut hdrs = String::new();
            for (k, v) in &headers {
                hdrs.push_str(&format!("req.Header.Set(\"{k}\", \"{}\")\n", v.replace('"', "\\\"")));
            }
            format!(
                "req, _ := http.NewRequest(\"{}\", \"{url}\", {body_var})\n{hdrs}resp, err := http.DefaultClient.Do(req)",
                endpoint.method
            )
        }
        _ => generate_code(endpoint, project, env_id, "curl"),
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
        if !ep.body.trim().is_empty() {
            md.push_str("#### 请求示例\n\n```json\n");
            md.push_str(ep.body.trim());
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
