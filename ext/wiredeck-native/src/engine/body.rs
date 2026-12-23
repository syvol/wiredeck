//! The editor stores text, ordered form rows or a picked file as a string.
//! Only the HTTP boundary converts that representation into bytes. A project
//! cannot ask the sender to read an arbitrary local file by supplying a path.
use std::collections::BTreeMap;

use base64::{Engine, engine::general_purpose::STANDARD};
use bytes::Bytes;
use serde::Deserialize;
use serde_json::Value;

use crate::{env::interpolate, model::EndpointDoc};

pub fn media_type(kind: &str) -> &'static str {
    match kind {
        "none" => "",
        "form-data" | "formdata" => "multipart/form-data",
        "form" | "urlencoded" | "x-www-form-urlencoded" => "application/x-www-form-urlencoded",
        "xml" => "application/xml",
        "text" => "text/plain",
        "binary" => "application/octet-stream",
        "msgpack" => "application/msgpack",
        _ => "application/json",
    }
}

pub fn kind_for_media_type(content_type: &str) -> &'static str {
    let mime = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    match mime.as_str() {
        "multipart/form-data" => "form-data",
        "application/x-www-form-urlencoded" => "x-www-form-urlencoded",
        "text/xml" | "application/xml" => "xml",
        "application/octet-stream" => "binary",
        "application/msgpack" | "application/x-msgpack" => "msgpack",
        "application/graphql" => "graphql",
        "" | "application/json" => "json",
        t if t.ends_with("+json") => "json",
        t if t.ends_with("+xml") => "xml",
        _ => "text",
    }
}

#[derive(Deserialize)]
struct Attachment {
    name: String,
    #[serde(rename = "type", default)]
    mime: String,
    base64: String,
}

#[derive(Deserialize)]
struct Field {
    key: String,
    #[serde(default)]
    value: String,
    enabled: Option<bool>,
    file: Option<Attachment>,
}

fn decode(data: &str) -> Result<Vec<u8>, String> {
    STANDARD.decode(data.trim()).map_err(|e| {
        if crate::i18n::is_english() {
            format!("Invalid Base64 file content: {e}")
        } else {
            format!("无效的 Base64 文件内容: {e}")
        }
    })
}

fn form_fields(body: &str, vars: &BTreeMap<String, String>) -> Result<Vec<Field>, String> {
    let mut fields: Vec<Field> = if body.trim_start().starts_with('[') {
        serde_json::from_str(body).map_err(|e| {
            if crate::i18n::is_english() {
                format!("Invalid form fields: {e}")
            } else {
                format!("无效的表单字段: {e}")
            }
        })?
    } else {
        // Legacy 'form' endpoints contain a URL-encoded string.
        url::form_urlencoded::parse(body.as_bytes())
            .map(|(key, value)| Field {
                key: key.into_owned(),
                value: value.into_owned(),
                enabled: None,
                file: None,
            })
            .collect()
    };
    fields.retain(|f| f.enabled != Some(false) && !f.key.is_empty());
    for f in &mut fields {
        f.key = interpolate(&f.key, vars);
        f.value = interpolate(&f.value, vars);
    }
    Ok(fields)
}

fn quoted(s: &str) -> String {
    s.replace('\r', "%0D")
        .replace('\n', "%0A")
        .replace('"', "%22")
        .replace('\\', "%5C")
}

fn multipart(fields: Vec<Field>, boundary: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    for field in fields {
        let name = quoted(&field.key);
        out.extend_from_slice(
            format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"").as_bytes(),
        );
        if let Some(file) = field.file {
            if file.name.is_empty() {
                return Err(if crate::i18n::is_english() {
                    format!("Please choose a file for field {name}")
                } else {
                    format!("请为字段 {name} 选择文件")
                });
            }
            let filename = quoted(&file.name);
            let mime = if file.mime.is_empty() {
                "application/octet-stream"
            } else {
                &file.mime
            };
            http::HeaderValue::from_str(mime)
                .map_err(|_| crate::i18n::tr("无效的文件类型", "Invalid file media type"))?;
            out.extend_from_slice(
                format!("; filename=\"{filename}\"\r\nContent-Type: {mime}\r\n\r\n").as_bytes(),
            );
            out.extend_from_slice(&decode(&file.base64)?);
        } else {
            out.extend_from_slice(b"\r\n\r\n");
            out.extend_from_slice(field.value.as_bytes());
        }
        out.extend_from_slice(b"\r\n");
    }
    out.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    Ok(out)
}

fn graphql(body: &str, vars: &BTreeMap<String, String>) -> Result<Vec<u8>, String> {
    // Accept both a raw GraphQL document (including a shorthand selection)
    // and an imported JSON envelope with variables and operationName.
    let mut payload = match serde_json::from_str::<Value>(body) {
        Ok(v) if v.is_object() => v,
        _ => serde_json::json!({"query": body}),
    };
    let query = payload["query"]
        .as_str()
        .filter(|q| !q.trim().is_empty())
        .ok_or_else(|| crate::i18n::tr("请输入 GraphQL 查询", "Please enter a GraphQL query"))?;
    payload["query"] = Value::String(interpolate(query, vars));
    if let Some(name) = payload["operationName"].as_str() {
        if name.trim().is_empty() {
            payload.as_object_mut().unwrap().remove("operationName");
        } else {
            payload["operationName"] = Value::String(interpolate(name.trim(), vars));
        }
    }
    if let Some(value) = payload.get_mut("variables") {
        let raw = value
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| value.to_string());
        if raw.trim().is_empty() {
            payload.as_object_mut().unwrap().remove("variables");
        } else {
            let parsed: Value = serde_json::from_str(&interpolate(&raw, vars)).map_err(|e| {
                if crate::i18n::is_english() {
                    format!("GraphQL Variables is not valid JSON: {e}")
                } else {
                    format!("GraphQL Variables 不是有效的 JSON: {e}")
                }
            })?;
            if !parsed.is_object() && !parsed.is_null() {
                return Err(crate::i18n::tr(
                    "GraphQL Variables 必须是 JSON 对象",
                    "GraphQL Variables must be a JSON object",
                )
                .into());
            }
            *value = parsed;
        }
    }
    Ok(payload.to_string().into_bytes())
}

/// Public documentation includes form values but never the bytes of a picked file.
pub fn example(ep: &EndpointDoc) -> Option<Value> {
    if ep.body.trim().is_empty() {
        return None;
    }
    match ep.body_type.as_str() {
        "none" | "binary" => None,
        "form" | "urlencoded" | "x-www-form-urlencoded" | "form-data" | "formdata" => {
            let mut fields = serde_json::Map::new();
            for field in form_fields(&ep.body, &BTreeMap::new()).ok()? {
                let value = if field.file.is_some() {
                    "<file>".into()
                } else {
                    field.value
                };
                fields.insert(field.key, Value::String(value));
            }
            Some(Value::Object(fields))
        }
        "text" | "xml" => Some(Value::String(ep.body.clone())),
        "graphql" => serde_json::from_slice(&graphql(&ep.body, &BTreeMap::new()).ok()?).ok(),
        _ => serde_json::from_str(&ep.body).ok(),
    }
}

pub fn encode(
    ep: &EndpointDoc,
    vars: &BTreeMap<String, String>,
    headers: &mut Vec<(String, String)>,
) -> Result<Bytes, String> {
    // The transport calculates framing from the encoded bytes, not the source text.
    headers.retain(|(k, _)| {
        !k.eq_ignore_ascii_case("content-length") && !k.eq_ignore_ascii_case("transfer-encoding")
    });
    let body = &ep.body;
    let kind = ep.body_type.as_str();
    if kind == "none"
        || matches!(
            ep.method.trim().to_ascii_uppercase().as_str(),
            "TRACE" | "CONNECT"
        )
    {
        return Ok(Bytes::new());
    }
    let mut mime = media_type(kind).to_owned();
    let bytes = match kind {
        "form-data" | "formdata" => {
            let boundary = format!("Wiredeck-{}", uuid::Uuid::new_v4().simple());
            mime = format!("multipart/form-data; boundary={boundary}");
            headers.retain(|(k, _)| !k.eq_ignore_ascii_case("content-type"));
            multipart(form_fields(body, vars)?, &boundary)?
        }
        "form" | "urlencoded" | "x-www-form-urlencoded" => {
            let mut writer = url::form_urlencoded::Serializer::new(String::new());
            for row in form_fields(body, vars)? {
                writer.append_pair(&row.key, &row.value);
            }
            writer.finish().into_bytes()
        }
        "binary" => {
            if body.trim().is_empty() {
                return Err(crate::i18n::tr("请先选择二进制文件", "Please choose a binary file first").into());
            }
            if body.trim_start().starts_with('{') {
                let file: Attachment = serde_json::from_str(body).map_err(|e| {
                    if crate::i18n::is_english() {
                        format!("Invalid binary file: {e}")
                    } else {
                        format!("无效的二进制文件: {e}")
                    }
                })?;
                decode(&file.base64)?
            } else {
                decode(body)?
            }
        }
        "msgpack" => {
            let value: Value = serde_json::from_str(&interpolate(body, vars)).map_err(|e| {
                if crate::i18n::is_english() {
                    format!("MessagePack input is not valid JSON: {e}")
                } else {
                    format!("MessagePack 输入不是有效的 JSON: {e}")
                }
            })?;
            rmp_serde::to_vec_named(&value).map_err(|e| {
                if crate::i18n::is_english() {
                    format!("MessagePack encoding failed: {e}")
                } else {
                    format!("MessagePack 编码失败: {e}")
                }
            })?
        }
        "graphql" => {
            // The editor always sends a JSON envelope, including when the
            // original raw query was imported with application/graphql.
            headers.retain(|(key, value)| {
                !key.eq_ignore_ascii_case("content-type") || kind_for_media_type(value) != "graphql"
            });
            graphql(body, vars)?
        }
        _ => {
            if body.is_empty() {
                return Ok(Bytes::new());
            }
            if kind == "text" {
                mime.push_str("; charset=utf-8");
            }
            interpolate(body, vars).into_bytes()
        }
    };
    if !headers
        .iter()
        .any(|(name, _)| name.eq_ignore_ascii_case("content-type"))
    {
        headers.push(("Content-Type".into(), mime));
    }
    Ok(Bytes::from(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doc(kind: &str, body: &str) -> EndpointDoc {
        EndpointDoc {
            body_type: kind.into(),
            body: body.into(),
            method: "POST".into(),
            ..Default::default()
        }
    }

    #[test]
    fn invalid_structured_input_is_rejected_before_transport() {
        for (kind, body) in [
            ("msgpack", "{"),
            ("graphql", r#"{"query":"{ id }","variables":"[]"}"#),
            ("graphql", r#"{"query":""}"#),
            ("binary", "not base64"),
            ("binary", ""),
            (
                "form-data",
                r#"[{"key":"upload","file":{"name":"","base64":""}}]"#,
            ),
            (
                "form-data",
                r#"[{"key":"upload","file":{"name":"n","type":"a\r\nb","base64":""}}]"#,
            ),
        ] {
            assert!(
                encode(&doc(kind, body), &BTreeMap::new(), &mut vec![]).is_err(),
                "{kind}"
            );
        }
    }

    #[test]
    fn legacy_forms_and_content_headers() {
        let mut headers = vec![
            ("content-length".into(), "999".into()),
            ("Content-Type".into(), "application/custom".into()),
        ];
        let vars = BTreeMap::new();
        let legacy = doc("form", "a=x+y&a=%26&blank=");
        assert_eq!(encode(&legacy, &vars, &mut headers).unwrap(), legacy.body);
        assert_eq!(
            headers,
            [("Content-Type".to_owned(), "application/custom".to_owned())]
        );
        let form = doc("form-data", r#"[{"key":"say \"hi\"\n","value":"ok"}]"#);
        let bytes = encode(&form, &vars, &mut headers).unwrap();
        assert_eq!(headers.len(), 1);
        assert!(headers[0].1.starts_with("multipart/form-data; boundary="));
        assert!(
            std::str::from_utf8(&bytes)
                .unwrap()
                .contains("say %22hi%22%0A")
        );
        let query = graphql("{ viewer { id } }", &vars).unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&query).unwrap()["query"],
            "{ viewer { id } }"
        );
    }
}
