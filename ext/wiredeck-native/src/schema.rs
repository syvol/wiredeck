//! JSON Schema `$ref` resolver, request body validator/diagnostics,
//! response schema inference, and non-destructive Contract Drift detection.

use std::collections::HashMap;

use serde_json::{Map, Value, json};

use crate::model::{DriftIssue, KvParam, SchemaDiagnostic, SchemaDoc};

/// Pre-parsed O(1) lookup index over project schemas to avoid linear scans and repeated JSON
/// parsing when loading projects with hundreds of endpoints and `$ref` models.
pub struct SchemaIndex {
    values: Vec<Option<Value>>,
    by_rel: HashMap<String, usize>,
    by_tail: HashMap<String, usize>,
    by_exact: HashMap<String, usize>,
    by_lower: HashMap<String, usize>,
    by_slug: HashMap<String, usize>,
}

impl SchemaIndex {
    /// Builds an O(1) lookup index from loaded `SchemaDoc` entries.
    pub fn new(schemas: &[SchemaDoc]) -> Self {
        let mut values = Vec::with_capacity(schemas.len());
        let mut by_rel = HashMap::with_capacity(schemas.len());
        let mut by_tail = HashMap::with_capacity(schemas.len());
        let mut by_exact = HashMap::with_capacity(schemas.len());
        let mut by_lower = HashMap::with_capacity(schemas.len());
        let mut by_slug = HashMap::with_capacity(schemas.len());

        for (i, s) in schemas.iter().enumerate() {
            values.push(serde_json::from_str::<Value>(&s.schema_json).ok());
            if !s.rel_path.is_empty() {
                by_rel.entry(s.rel_path.clone()).or_insert(i);
                if let Some(tail) = s.rel_path.rsplit('/').next() {
                    by_tail.entry(tail.to_owned()).or_insert(i);
                }
            }
            if !s.name.is_empty() {
                by_exact.entry(s.name.clone()).or_insert(i);
                by_lower.entry(s.name.to_ascii_lowercase()).or_insert(i);
                let slug = crate::workspace::sanitize_slug(&s.name);
                if !slug.is_empty() {
                    by_slug.entry(slug).or_insert(i);
                }
            }
        }
        Self {
            values,
            by_rel,
            by_tail,
            by_exact,
            by_lower,
            by_slug,
        }
    }

    /// Resolves a `$ref` string in O(1) against the pre-parsed index, returning both the
    /// canonical schema slot index (for cycle detection) and parsed JSON Schema value.
    pub fn resolve_with_index(&self, ref_str: &str) -> Option<(usize, &Value)> {
        if let Some(&i) = self.by_rel.get(ref_str) {
            return self.values.get(i).and_then(Option::as_ref).map(|v| (i, v));
        }
        let raw_tail = ref_str.rsplit('/').next().unwrap_or(ref_str);
        if let Some(&i) = self.by_tail.get(raw_tail) {
            return self.values.get(i).and_then(Option::as_ref).map(|v| (i, v));
        }
        let unescaped = raw_tail.replace("~1", "/").replace("~0", "~");
        let decoded = percent_encoding::percent_decode_str(&unescaped)
            .decode_utf8_lossy()
            .into_owned();
        let stem = decoded
            .strip_suffix(".schema.yaml")
            .or_else(|| decoded.strip_suffix(".yaml"))
            .unwrap_or(&decoded);
        let idx = self
            .by_exact
            .get(stem)
            .or_else(|| self.by_lower.get(&stem.to_ascii_lowercase()))
            .or_else(|| {
                let slug = crate::workspace::sanitize_slug(stem);
                if slug.is_empty() {
                    None
                } else {
                    self.by_slug.get(&slug)
                }
            })
            .copied()?;
        self.values.get(idx).and_then(Option::as_ref).map(|v| (idx, v))
    }

    /// Resolves a `$ref` string in O(1) against the pre-parsed index.
    pub fn resolve(&self, ref_str: &str) -> Option<&Value> {
        self.resolve_with_index(ref_str).map(|(_, v)| v)
    }
}

fn deref_schema_indexed_inner(
    schema: &Value,
    idx: &SchemaIndex,
    depth: u8,
    active: &mut Vec<usize>,
) -> Value {
    if depth > 8 {
        return schema.clone();
    }
    if let Some(obj) = schema.as_object() {
        if let Some(ref_str) = obj.get("$ref").and_then(Value::as_str) {
            if let Some((target_idx, target)) = idx.resolve_with_index(ref_str) {
                if active.contains(&target_idx) {
                    // Break recursive self-referential `$ref` cycles cleanly while keeping `$ref`.
                    return schema.clone();
                }
                active.push(target_idx);
                let mut resolved = deref_schema_indexed_inner(target, idx, depth + 1, active);
                active.pop();
                if let Some(res_map) = resolved.as_object_mut() {
                    res_map.insert("x-wiredeck-ref".to_owned(), Value::String(ref_str.to_owned()));
                    if let Some(desc) = obj.get("description").and_then(Value::as_str) {
                        if !desc.trim().is_empty() {
                            res_map.insert("description".to_owned(), Value::String(desc.to_owned()));
                        }
                    }
                    if let Some(title) = obj.get("title").and_then(Value::as_str) {
                        let has_desc = res_map
                            .get("description")
                            .and_then(Value::as_str)
                            .map(|s| !s.trim().is_empty())
                            .unwrap_or(false);
                        if !title.trim().is_empty() && !has_desc {
                            res_map.insert("title".to_owned(), Value::String(title.to_owned()));
                        }
                    }
                    if obj.get("nullable") == Some(&Value::Bool(true)) {
                        res_map.insert("nullable".to_owned(), Value::Bool(true));
                    }
                }
                return resolved;
            }
        }
        let mut next = Map::new();
        for (k, v) in obj {
            next.insert(k.clone(), deref_schema_indexed_inner(v, idx, depth + 1, active));
        }
        return Value::Object(next);
    }
    if let Some(arr) = schema.as_array() {
        return Value::Array(
            arr.iter()
                .map(|item| deref_schema_indexed_inner(item, idx, depth + 1, active))
                .collect(),
        );
    }
    schema.clone()
}

/// Recursively resolves nested `$ref` pointers using an O(1) `SchemaIndex` with cycle protection
/// and preservation of outer field descriptions and `x-wiredeck-ref` origin tags.
pub fn deref_schema_indexed(schema: &Value, idx: &SchemaIndex, depth: u8) -> Value {
    let mut active = Vec::new();
    deref_schema_indexed_inner(schema, idx, depth, &mut active)
}

/// Resolves a `$ref` string (e.g. `"../../schemas/CreateOrderReq.schema.yaml"`,
/// `"#/components/schemas/v1.CreateOrderReq"`, or `"#/definitions/Page%C2%ABNote%C2%BB"`)
/// against loaded project schemas.
pub fn resolve_schema_ref(ref_str: &str, schemas: &[SchemaDoc]) -> Option<Value> {
    let raw_tail = ref_str.rsplit('/').next().unwrap_or(ref_str);
    let unescaped = raw_tail.replace("~1", "/").replace("~0", "~");
    let decoded = percent_encoding::percent_decode_str(&unescaped)
        .decode_utf8_lossy()
        .into_owned();
    let stem = decoded
        .strip_suffix(".schema.yaml")
        .or_else(|| decoded.strip_suffix(".yaml"))
        .unwrap_or(&decoded);
    let stem_slug = crate::workspace::sanitize_slug(stem);

    let found = schemas.iter().find(|s| {
        s.rel_path == ref_str
            || s.rel_path.ends_with(raw_tail)
            || s.name == stem
            || s.name.eq_ignore_ascii_case(stem)
            || (!stem_slug.is_empty() && crate::workspace::sanitize_slug(&s.name) == stem_slug)
    })?;
    serde_json::from_str::<Value>(&found.schema_json).ok()
}

/// Synthesizes a starter JSON value from a JSON Schema (following `$ref` up to a safe depth).
pub fn generate_sample_value(schema: &Value, schemas: &[SchemaDoc], depth: u8) -> Option<Value> {
    if depth > 6 {
        return None;
    }
    let obj = schema.as_object()?;
    if let Some(ex) = obj.get("example") {
        if !ex.is_null() {
            return Some(ex.clone());
        }
    }
    if let Some(def) = obj.get("default") {
        if !def.is_null() {
            return Some(def.clone());
        }
    }
    if let Some(ref_str) = obj.get("$ref").and_then(Value::as_str) {
        if let Some(target) = resolve_schema_ref(ref_str, schemas) {
            return generate_sample_value(&target, schemas, depth + 1);
        }
        return Some(Value::Object(Map::new()));
    }
    if let Some(all_of) = obj.get("allOf").and_then(Value::as_array) {
        let mut merged = Map::new();
        for sub in all_of {
            if let Some(Value::Object(sub_map)) = generate_sample_value(sub, schemas, depth + 1) {
                for (k, v) in sub_map {
                    merged.insert(k, v);
                }
            }
        }
        if !merged.is_empty() {
            return Some(Value::Object(merged));
        }
    }
    for union_key in ["oneOf", "anyOf"] {
        if let Some(first) = obj
            .get(union_key)
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
        {
            if let Some(v) = generate_sample_value(first, schemas, depth + 1) {
                return Some(v);
            }
        }
    }
    if let Some(enum_vals) = obj.get("enum").and_then(Value::as_array) {
        if let Some(first) = enum_vals.first() {
            return Some(first.clone());
        }
    }
    if let Some(props) = obj.get("properties").and_then(Value::as_object) {
        let mut out = Map::new();
        for (k, prop_schema) in props {
            let val = generate_sample_value(prop_schema, schemas, depth + 1)
                .unwrap_or(Value::Null);
            out.insert(k.clone(), val);
        }
        return Some(Value::Object(out));
    }
    let schema_type = obj.get("type").and_then(Value::as_str).unwrap_or("");
    match schema_type {
        "object" => Some(Value::Object(Map::new())),
        "array" => {
            if depth < 5 {
                if let Some(items) = obj.get("items") {
                    if let Some(item_val) = generate_sample_value(items, schemas, depth + 1) {
                        return Some(Value::Array(vec![item_val]));
                    }
                }
            }
            Some(Value::Array(Vec::new()))
        }
        "string" => {
            let fmt = obj.get("format").and_then(Value::as_str).unwrap_or("");
            let s = match fmt {
                "date-time" => "2026-01-01T00:00:00Z",
                "date" => "2026-01-01",
                "uuid" => "00000000-0000-0000-0000-000000000000",
                _ => "",
            };
            Some(Value::String(s.to_owned()))
        }
        "integer" | "number" => Some(json!(0)),
        "boolean" => Some(Value::Bool(false)),
        _ => None,
    }
}

/// Synthesizes a pretty-printed starter JSON body string from a JSON Schema.
pub fn generate_sample_json(schema: &Value, schemas: &[SchemaDoc]) -> String {
    match generate_sample_value(schema, schemas, 0) {
        Some(v) if !v.is_null() => serde_json::to_string_pretty(&v).unwrap_or_default(),
        _ => String::new(),
    }
}

/// Recursively resolves nested `$ref` pointers inside a JSON Schema value.
pub fn deref_schema(schema: &Value, schemas: &[SchemaDoc], depth: u8) -> Value {
    let idx = SchemaIndex::new(schemas);
    deref_schema_indexed(schema, &idx, depth)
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
                message: if crate::i18n::is_english() {
                    format!("{path}: spec expects `{expected_type}`, got `{actual_type}`")
                } else {
                    format!("{path}: 文档期望 `{expected_type}`，实际返回 `{actual_type}`")
                },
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
                        message: if crate::i18n::is_english() {
                            format!("{path}.{r}: marked required in spec, but missing from response")
                        } else {
                            format!("{path}.{r}: 文档标记为必填，但实际响应缺失该字段")
                        },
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
                    message: if crate::i18n::is_english() {
                        format!("{child_path}: undeclared field in response (`{actual_type}`)")
                    } else {
                        format!("{child_path}: 实际响应新增未声明字段 (`{actual_type}`)")
                    },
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
