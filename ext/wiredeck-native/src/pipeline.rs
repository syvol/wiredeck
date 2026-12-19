//! Fast Rust-native JSONPath extractor and declarative assertion evaluator.

use std::collections::BTreeMap;

use serde_json::Value;

use crate::model::{AssertionResult, AssertionRule, ExtractRule, KvParam};

/// Evaluates lightweight JSONPath queries such as:
/// - `$.order_id`
/// - `$.data.items[0].name`
/// - `$.items.length`
/// - `$['x-id']`
pub fn eval_jsonpath(root: &Value, path: &str) -> Option<Value> {
    let trimmed = path.trim();
    let rest = trimmed.strip_prefix('$')?;
    let mut current = root;
    let bytes = rest.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        match bytes[i] {
            b'.' => {
                i += 1;
                let start = i;
                while i < bytes.len() && bytes[i] != b'.' && bytes[i] != b'[' {
                    i += 1;
                }
                let key = &rest[start..i];
                if key == "length" {
                    if let Some(arr) = current.as_array() {
                        return Some(Value::from(arr.len() as u64));
                    }
                    if let Some(s) = current.as_str() {
                        return Some(Value::from(s.chars().count() as u64));
                    }
                }
                current = current.get(key)?;
            }
            b'[' => {
                i += 1;
                let start = i;
                while i < bytes.len() && bytes[i] != b']' {
                    i += 1;
                }
                let inner = rest[start..i].trim();
                if i < bytes.len() {
                    i += 1;
                }
                if (inner.starts_with('\'') && inner.ends_with('\''))
                    || (inner.starts_with('"') && inner.ends_with('"'))
                {
                    let key = &inner[1..inner.len().saturating_sub(1)];
                    current = current.get(key)?;
                } else if let Ok(idx) = inner.parse::<usize>() {
                    current = current.get(idx)?;
                } else {
                    return None;
                }
            }
            _ => return None,
        }
    }
    Some(current.clone())
}

/// Converts a JSON value to a clean string representation for variable storage.
pub fn json_value_to_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// Executes declarative extractors against a response.
pub fn run_extractors(
    rules: &[ExtractRule],
    status_code: i32,
    headers: &[KvParam],
    body_text: &str,
) -> BTreeMap<String, String> {
    let mut extracted = BTreeMap::new();
    let parsed_json = serde_json::from_str::<Value>(body_text).ok();

    for rule in rules {
        if rule.var_name.trim().is_empty() {
            continue;
        }
        let val = match rule.source.as_str() {
            "status" => Some(status_code.to_string()),
            "header" => headers
                .iter()
                .find(|h| h.key.eq_ignore_ascii_case(rule.expr.trim()))
                .map(|h| h.value.clone()),
            "body.jsonpath" | "" => parsed_json
                .as_ref()
                .and_then(|json| eval_jsonpath(json, &rule.expr))
                .map(|v| json_value_to_string(&v)),
            _ => None,
        };
        if let Some(v) = val {
            extracted.insert(rule.var_name.clone(), v);
        }
    }
    extracted
}

/// Evaluates declarative assertions against response metrics and JSON body.
pub fn run_assertions(
    rules: &[AssertionRule],
    status_code: i32,
    latency_ms: u64,
    ttft_ms: u64,
    headers: &[KvParam],
    body_text: &str,
) -> Vec<AssertionResult> {
    let parsed_json = serde_json::from_str::<Value>(body_text).ok();
    let mut results = Vec::new();

    for rule in rules {
        if !rule.enabled || rule.expr.trim().is_empty() {
            continue;
        }
        let (passed, actual_value, message) = eval_single_assertion(
            &rule.expr,
            status_code,
            latency_ms,
            ttft_ms,
            headers,
            parsed_json.as_ref(),
            body_text,
        );
        results.push(AssertionResult {
            name: if rule.name.is_empty() {
                rule.expr.clone()
            } else {
                rule.name.clone()
            },
            expr: rule.expr.clone(),
            passed,
            actual_value,
            message,
        });
    }
    results
}

/// Evaluates an expression of the form `<lhs> <op> <rhs>` against a JSON payload
/// (reused for WebSocket receive event matchers too).
pub fn eval_json_match(expr: &str, json: &Value) -> bool {
    let (passed, _, _) = eval_single_assertion(expr, 0, 0, 0, &[], Some(json), "");
    passed
}

fn eval_single_assertion(
    expr: &str,
    status_code: i32,
    latency_ms: u64,
    ttft_ms: u64,
    headers: &[KvParam],
    json: Option<&Value>,
    body_text: &str,
) -> (bool, String, String) {
    let ops = ["==", "!=", "<=", ">=", "<", ">", " contains "];
    let mut found = None;
    for op in ops {
        if let Some(idx) = expr.find(op) {
            let lhs = expr[..idx].trim();
            let rhs = expr[idx + op.len()..].trim();
            found = Some((lhs, op.trim(), rhs));
            break;
        }
    }
    let Some((lhs_expr, op, rhs_raw)) = found else {
        return (
            false,
            String::new(),
            format!("Unsupported assertion syntax: {expr}"),
        );
    };

    let lhs_val: Option<Value> = match lhs_expr {
        "status" => Some(Value::from(status_code)),
        "latency_ms" => Some(Value::from(latency_ms)),
        "ttft_ms" => Some(Value::from(ttft_ms)),
        "body" => Some(Value::String(body_text.to_owned())),
        s if s.starts_with("header.") => {
            let hname = &s["header.".len()..];
            headers
                .iter()
                .find(|h| h.key.eq_ignore_ascii_case(hname))
                .map(|h| Value::String(h.value.clone()))
        }
        s if s.starts_with('$') => json.and_then(|j| eval_jsonpath(j, s)),
        _ => None,
    };

    let actual_str = lhs_val
        .as_ref()
        .map(json_value_to_string)
        .unwrap_or_else(|| "null".to_owned());

    let rhs_val: Value = if rhs_raw == "null" {
        Value::Null
    } else if rhs_raw == "true" {
        Value::Bool(true)
    } else if rhs_raw == "false" {
        Value::Bool(false)
    } else if (rhs_raw.starts_with('"') && rhs_raw.ends_with('"'))
        || (rhs_raw.starts_with('\'') && rhs_raw.ends_with('\''))
    {
        Value::String(rhs_raw[1..rhs_raw.len().saturating_sub(1)].to_owned())
    } else if let Ok(n) = rhs_raw.parse::<f64>() {
        serde_json::Number::from_f64(n)
            .map(Value::Number)
            .unwrap_or(Value::String(rhs_raw.to_owned()))
    } else {
        Value::String(rhs_raw.to_owned())
    };

    let lhs_eff = lhs_val.unwrap_or(Value::Null);
    let passed = match op {
        "==" => values_equal(&lhs_eff, &rhs_val),
        "!=" => !values_equal(&lhs_eff, &rhs_val),
        "<" => compare_f64(&lhs_eff, &rhs_val).is_some_and(|(a, b)| a < b),
        "<=" => compare_f64(&lhs_eff, &rhs_val).is_some_and(|(a, b)| a <= b),
        ">" => compare_f64(&lhs_eff, &rhs_val).is_some_and(|(a, b)| a > b),
        ">=" => compare_f64(&lhs_eff, &rhs_val).is_some_and(|(a, b)| a >= b),
        "contains" => json_value_to_string(&lhs_eff).contains(&json_value_to_string(&rhs_val)),
        _ => false,
    };

    let message = if passed {
        format!("PASS ({actual_str} {op} {rhs_raw})")
    } else {
        format!("Expected `{lhs_expr}` ({actual_str}) {op} {rhs_raw}")
    };
    (passed, actual_str, message)
}

fn values_equal(a: &Value, b: &Value) -> bool {
    if let (Some(fa), Some(fb)) = (value_as_f64(a), value_as_f64(b)) {
        return (fa - fb).abs() < f64::EPSILON;
    }
    a == b
}

fn compare_f64(a: &Value, b: &Value) -> Option<(f64, f64)> {
    Some((value_as_f64(a)?, value_as_f64(b)?))
}

fn value_as_f64(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.parse::<f64>().ok(),
        _ => None,
    }
}
