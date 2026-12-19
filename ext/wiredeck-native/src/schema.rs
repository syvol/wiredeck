//! JSON Schema `$ref` resolver, request body validator/diagnostics,
//! response schema inference, and non-destructive Contract Drift detection.

use serde_json::{Map, Value, json};

use crate::model::{DriftIssue, KvParam, SchemaDiagnostic, SchemaDoc};

/// Resolves a `$ref` string (e.g. `"../../schemas/CreateOrderReq.schema.yaml"`)
/// against loaded project schemas.
pub fn resolve_schema_ref(ref_str: &str, schemas: &[SchemaDoc]) -> Option<Value> {
    let file_name = ref_str.rsplit('/').next().unwrap_or(ref_str);
    let stem = file_name
        .strip_suffix(".schema.yaml")
        .or_else(|| file_name.strip_suffix(".yaml"))
        .unwrap_or(file_name);

    let found = schemas.iter().find(|s| {
        s.rel_path == ref_str
            || s.rel_path.ends_with(file_name)
            || s.name.eq_ignore_ascii_case(stem)
    })?;
    serde_json::from_str::<Value>(&found.schema_json).ok()
}

/// Recursively resolves nested `$ref` pointers inside a JSON Schema value.
pub fn deref_schema(schema: &Value, schemas: &[SchemaDoc], depth: u8) -> Value {
    if depth > 8 {
        return schema.clone();
    }
    if let Some(obj) = schema.as_object() {
        if let Some(ref_str) = obj.get("$ref").and_then(Value::as_str) {
            if let Some(target) = resolve_schema_ref(ref_str, schemas) {
                return deref_schema(&target, schemas, depth + 1);
            }
        }
        let mut next = Map::new();
        for (k, v) in obj {
            next.insert(k.clone(), deref_schema(v, schemas, depth + 1));
        }
        return Value::Object(next);
    }
    if let Some(arr) = schema.as_array() {
        return Value::Array(
            arr.iter()
                .map(|item| deref_schema(item, schemas, depth + 1))
                .collect(),
        );
    }
    schema.clone()
}

/// Extracts top-level property descriptors from a JSON Schema for editor autocomplete & docs.
pub fn extract_schema_fields(schema_json: &str, schemas: &[SchemaDoc]) -> Vec<KvParam> {
    let Ok(raw) = serde_json::from_str::<Value>(schema_json) else {
        return Vec::new();
    };
    let resolved = deref_schema(&raw, schemas, 0);
    let required_list: Vec<String> = resolved
        .get("required")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(ToOwned::to_owned)
                .collect()
        })
        .unwrap_or_default();

    let Some(props) = resolved.get("properties").and_then(Value::as_object) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (k, prop) in props {
        let param_type = prop
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("any")
            .to_owned();
        let description = prop
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let example = prop
            .get("example")
            .map(|v| match v {
                Value::String(s) => s.clone(),
                other => other.to_string(),
            })
            .unwrap_or_default();
        let enum_values = prop
            .get("enum")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .map(|v| match v {
                        Value::String(s) => s.clone(),
                        other => other.to_string(),
                    })
                    .collect()
            })
            .unwrap_or_default();
        out.push(KvParam {
            key: k.clone(),
            value: example.clone(),
            enabled: true,
            param_type,
            required: required_list.iter().any(|r| r == k),
            description,
            example,
            enum_values,
        });
    }
    out
}

/// Validates request JSON text against a JSON Schema and returns `<Editor>` diagnostics.
pub fn validate_json_against_schema(
    json_text: &str,
    schema_json: &str,
    schemas: &[SchemaDoc],
) -> Vec<SchemaDiagnostic> {
    if json_text.trim().is_empty() {
        return Vec::new();
    }
    let parsed = match serde_json::from_str::<Value>(json_text) {
        Ok(v) => v,
        Err(err) => {
            return vec![SchemaDiagnostic {
                line: err.line().saturating_sub(1) as u32,
                column: err.column().saturating_sub(1) as u32,
                message: format!("JSON syntax error: {err}"),
                severity: "error".to_owned(),
            }];
        }
    };
    if schema_json.trim().is_empty() {
        return Vec::new();
    }
    let Ok(raw_schema) = serde_json::from_str::<Value>(schema_json) else {
        return Vec::new();
    };
    let schema = deref_schema(&raw_schema, schemas, 0);
    let mut diags = Vec::new();
    validate_node(&parsed, &schema, "$", json_text, &mut diags);
    diags
}

fn validate_node(
    val: &Value,
    schema: &Value,
    path: &str,
    source_text: &str,
    out: &mut Vec<SchemaDiagnostic>,
) {
    if let Some(expected_type) = schema.get("type").and_then(Value::as_str) {
        let actual_type = json_type_name(val);
        let compatible = expected_type == actual_type
            || (expected_type == "number" && actual_type == "integer");
        if !compatible {
            let line = locate_key_line(source_text, path);
            out.push(SchemaDiagnostic {
                line,
                column: 0,
                message: format!("{path}: expected `{expected_type}`, got `{actual_type}`"),
                severity: "warning".to_owned(),
            });
            return;
        }
    }

    if let Some(enum_arr) = schema.get("enum").and_then(Value::as_array) {
        if !enum_arr.iter().any(|allowed| allowed == val) {
            let line = locate_key_line(source_text, path);
            out.push(SchemaDiagnostic {
                line,
                column: 0,
                message: format!("{path}: value {val} is not in allowed enum {enum_arr:?}"),
                severity: "warning".to_owned(),
            });
        }
    }

    if let Some(n) = val.as_f64() {
        if let Some(min) = schema.get("minimum").and_then(Value::as_f64) {
            if n < min {
                out.push(SchemaDiagnostic {
                    line: locate_key_line(source_text, path),
                    column: 0,
                    message: format!("{path}: value {n} is below minimum {min}"),
                    severity: "warning".to_owned(),
                });
            }
        }
        if let Some(max) = schema.get("maximum").and_then(Value::as_f64) {
            if n > max {
                out.push(SchemaDiagnostic {
                    line: locate_key_line(source_text, path),
                    column: 0,
                    message: format!("{path}: value {n} exceeds maximum {max}"),
                    severity: "warning".to_owned(),
                });
            }
        }
    }

    if let (Some(obj), Some(props)) = (
        val.as_object(),
        schema.get("properties").and_then(Value::as_object),
    ) {
        if let Some(req) = schema.get("required").and_then(Value::as_array) {
            for r in req.iter().filter_map(Value::as_str) {
                if !obj.contains_key(r) {
                    out.push(SchemaDiagnostic {
                        line: 0,
                        column: 0,
                        message: format!("{path}.{r}: missing required property"),
                        severity: "error".to_owned(),
                    });
                }
            }
        }
        for (k, v) in obj {
            if let Some(prop_schema) = props.get(k) {
                validate_node(v, prop_schema, &format!("{path}.{k}"), source_text, out);
            }
        }
    }
}

fn locate_key_line(source_text: &str, path: &str) -> u32 {
    let key = path.rsplit('.').next().unwrap_or("");
    if key.is_empty() || key == "$" {
        return 0;
    }
    let needle = format!("\"{key}\"");
    for (idx, line) in source_text.lines().enumerate() {
        if line.contains(&needle) {
            return idx as u32;
        }
    }
    0
}

/// Infers a clean JSON Schema from a live JSON value.
pub fn infer_schema_from_json(value: &Value) -> Value {
    match value {
        Value::Null => json!({ "type": "null" }),
        Value::Bool(b) => json!({ "type": "boolean", "example": b }),
        Value::Number(n) => {
            if n.is_i64() || n.is_u64() {
                json!({ "type": "integer", "example": n })
            } else {
                json!({ "type": "number", "example": n })
            }
        }
        Value::String(s) => json!({ "type": "string", "example": s }),
        Value::Array(arr) => {
            let items = arr
                .first()
                .map(infer_schema_from_json)
                .unwrap_or_else(|| json!({}));
            json!({ "type": "array", "items": items })
        }
        Value::Object(map) => {
            let mut props = Map::new();
            let mut req = Vec::new();
            for (k, v) in map {
                props.insert(k.clone(), infer_schema_from_json(v));
                if !v.is_null() {
                    req.push(Value::String(k.clone()));
                }
            }
            json!({
                "type": "object",
                "required": req,
                "properties": props,
            })
        }
    }
}

/// Detects Contract Drift between an actual JSON response and a documented JSON Schema.
pub fn detect_contract_drift(
    actual: &Value,
    expected_schema_json: &str,
    schemas: &[SchemaDoc],
) -> Vec<DriftIssue> {
    if expected_schema_json.trim().is_empty() {
        return Vec::new();
    }
    let Ok(raw_schema) = serde_json::from_str::<Value>(expected_schema_json) else {
        return Vec::new();
    };
    let expected = deref_schema(&raw_schema, schemas, 0);
    let mut issues = Vec::new();
    compare_drift(actual, &expected, "$", &mut issues);
    issues
}

fn compare_drift(actual: &Value, expected: &Value, path: &str, issues: &mut Vec<DriftIssue>) {
    if let Some(expected_type) = expected.get("type").and_then(Value::as_str) {
        let actual_type = json_type_name(actual);
        let compatible = expected_type == actual_type
            || (expected_type == "number" && actual_type == "integer");
        if !compatible {
            issues.push(DriftIssue {
                path: path.to_owned(),
                issue_type: "type_mismatch".to_owned(),
                expected: expected_type.to_owned(),
                actual: actual_type.to_owned(),
                message: format!("{path}: 文档期望 `{expected_type}`，实际返回 `{actual_type}`"),
            });
            return;
        }
    }

    if let (Some(actual_obj), Some(expected_props)) = (
        actual.as_object(),
        expected.get("properties").and_then(Value::as_object),
    ) {
        if let Some(req) = expected.get("required").and_then(Value::as_array) {
            for r in req.iter().filter_map(Value::as_str) {
                if !actual_obj.contains_key(r) {
                    issues.push(DriftIssue {
                        path: format!("{path}.{r}"),
                        issue_type: "missing_required".to_owned(),
                        expected: "required".to_owned(),
                        actual: "absent".to_owned(),
                        message: format!("{path}.{r}: 文档标记为必填，但实际响应缺失该字段"),
                    });
                }
            }
        }

        for (k, v) in actual_obj {
            let child_path = format!("{path}.{k}");
            if let Some(prop_schema) = expected_props.get(k) {
                compare_drift(v, prop_schema, &child_path, issues);
            } else {
                let actual_type = json_type_name(v);
                issues.push(DriftIssue {
                    path: child_path.clone(),
                    issue_type: "undeclared_field".to_owned(),
                    expected: "undeclared".to_owned(),
                    actual: actual_type.to_owned(),
                    message: format!("{child_path}: 实际响应新增未声明字段 (`{actual_type}`)"),
                });
            }
        }
    }

    if let (Some(actual_arr), Some(item_schema)) = (actual.as_array(), expected.get("items")) {
        if let Some(first) = actual_arr.first() {
            compare_drift(first, item_schema, &format!("{path}[0]"), issues);
        }
    }
}

/// Non-destructively merges inferred fields from an actual JSON response into an existing
/// documented schema, preserving all existing `description` and `enum` annotations.
pub fn merge_inferred_into_schema(existing_schema_json: &str, actual: &Value) -> Value {
    let existing = serde_json::from_str::<Value>(existing_schema_json).ok();
    match existing {
        Some(base) => merge_schema_values(&base, &infer_schema_from_json(actual)),
        None => infer_schema_from_json(actual),
    }
}

fn merge_schema_values(existing: &Value, inferred: &Value) -> Value {
    let (Some(base_obj), Some(inf_obj)) = (existing.as_object(), inferred.as_object()) else {
        return inferred.clone();
    };
    let mut merged = base_obj.clone();
    if let Some(t) = inf_obj.get("type") {
        merged.insert("type".to_owned(), t.clone());
    }
    if let (Some(base_props), Some(inf_props)) = (
        base_obj.get("properties").and_then(Value::as_object),
        inf_obj.get("properties").and_then(Value::as_object),
    ) {
        let mut next_props = base_props.clone();
        for (k, inf_v) in inf_props {
            if let Some(old_v) = base_props.get(k) {
                next_props.insert(k.clone(), merge_schema_values(old_v, inf_v));
            } else {
                next_props.insert(k.clone(), inf_v.clone());
            }
        }
        merged.insert("properties".to_owned(), Value::Object(next_props));
    } else if let Some(inf_props) = inf_obj.get("properties") {
        merged.insert("properties".to_owned(), inf_props.clone());
    }
    Value::Object(merged)
}

fn json_type_name(v: &Value) -> &'static str {
    match v {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(n) => {
            if n.is_i64() || n.is_u64() {
                "integer"
            } else {
                "number"
            }
        }
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}
