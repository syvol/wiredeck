//! M7 Collection Runner: folder filtering, Saved Case expansion,
//! CSV / JSON data-driven iterations, sequential variable chaining,
//! concurrent worker pool execution, and P50 / P95 / P99 latency statistics.

use std::{collections::BTreeMap, path::Path, sync::Arc, time::Instant};

use futures_util::future::join_all;
use serde_json::Value;
use tokio::sync::Semaphore;

use crate::{
    engine,
    model::{
        CollectionRunOptions, CollectionRunReport, EndpointDoc, ExecuteRequestOptions, KvParam,
        ProtocolKind, RunnerItemResult, SavedCase,
    },
    workspace,
};

/// Parses a data-driven dataset from either a JSON array of objects or CSV text.
/// Returns at least one empty row when `raw` is empty so the suite runs once.
pub fn parse_dataset(raw: &str) -> Result<Vec<BTreeMap<String, String>>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(vec![BTreeMap::new()]);
    }

    if trimmed.starts_with('[') {
        let val: Value =
            serde_json::from_str(trimmed).map_err(|e| format!("Invalid JSON dataset: {e}"))?;
        let arr = val
            .as_array()
            .ok_or_else(|| "JSON dataset must be an array of objects".to_owned())?;
        if arr.is_empty() {
            return Ok(vec![BTreeMap::new()]);
        }
        let mut rows = Vec::with_capacity(arr.len());
        for (idx, item) in arr.iter().enumerate() {
            let obj = item
                .as_object()
                .ok_or_else(|| format!("Dataset item #{idx} must be a JSON object"))?;
            let mut row = BTreeMap::new();
            for (k, v) in obj {
                let s = match v {
                    Value::String(st) => st.clone(),
                    Value::Number(n) => n.to_string(),
                    Value::Bool(b) => b.to_string(),
                    Value::Null => String::new(),
                    other => other.to_string(),
                };
                row.insert(k.clone(), s);
            }
            rows.push(row);
        }
        return Ok(rows);
    }

    // CSV parsing (supports quoted fields with embedded commas and double-quote escapes)
    let lines: Vec<&str> = trimmed
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    if lines.len() < 2 {
        return Err("CSV dataset requires a header row and at least one data row".to_owned());
    }
    let headers = parse_csv_line(lines[0]);
    if headers.is_empty() {
        return Err("CSV header row is empty".to_owned());
    }

    let mut rows = Vec::with_capacity(lines.len() - 1);
    for line in &lines[1..] {
        let cols = parse_csv_line(line);
        let mut row = BTreeMap::new();
        for (i, h) in headers.iter().enumerate() {
            let key = h.trim();
            if !key.is_empty() {
                let val = cols.get(i).cloned().unwrap_or_default();
                row.insert(key.to_owned(), val);
            }
        }
        rows.push(row);
    }
    Ok(rows)
}

fn parse_csv_line(line: &str) -> Vec<String> {
    let mut fields = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();

    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    cur.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                cur.push(ch);
            }
        } else if ch == '"' {
            in_quotes = true;
        } else if ch == ',' {
            fields.push(std::mem::take(&mut cur).trim().to_owned());
        } else {
            cur.push(ch);
        }
    }
    fields.push(cur.trim().to_owned());
    fields
}

fn apply_saved_case(base: &EndpointDoc, case: &SavedCase) -> EndpointDoc {
    let mut ep = base.clone();
    if !case.body_type.is_empty() {
        ep.body_type = case.body_type.clone();
    }
    if !case.body_type.is_empty() || !case.body.is_empty() {
        ep.body = case.body.clone();
    }
    if !case.path_params.is_empty() {
        merge_kv_overrides(&mut ep.path_params, &case.path_params);
    }
    if !case.headers.is_empty() {
        merge_kv_overrides(&mut ep.headers, &case.headers);
    }
    if !case.query.is_empty() {
        merge_kv_overrides(&mut ep.query, &case.query);
    }
    if !case.assertions.is_empty() {
        ep.pipeline.assertions = case.assertions.clone();
    }
    ep
}

fn merge_kv_overrides(target: &mut Vec<KvParam>, overrides: &[KvParam]) {
    for ov in overrides {
        if let Some(existing) = target
            .iter_mut()
            .find(|t| t.key.eq_ignore_ascii_case(&ov.key))
        {
            existing.value = ov.value.clone();
            existing.enabled = ov.enabled;
        } else {
            target.push(ov.clone());
        }
    }
}

struct TargetWork {
    endpoint: EndpointDoc,
    case_name: String,
    case_vars: BTreeMap<String, String>,
}

/// Executes a collection run with folder filtering, Saved Case expansion,
/// data-driven CSV/JSON rows, sequential chaining or concurrent workers, and percentile metrics.
pub async fn execute_collection_run(
    opts: CollectionRunOptions,
) -> Result<CollectionRunReport, String> {
    let start = Instant::now();
    let project = workspace::load_project(Path::new(&opts.root_path), Some(&opts.env_id))?;
    let env_id = if opts.env_id.trim().is_empty() {
        project.active_environment.clone()
    } else {
        opts.env_id.clone()
    };

    let folder_filter = opts.folder_filter.trim().trim_matches('/').to_owned();
    let mut works: Vec<TargetWork> = Vec::new();

    for ep in &project.endpoints {
        if !matches!(ep.kind, ProtocolKind::Http | ProtocolKind::Grpc) {
            continue;
        }
        if !folder_filter.is_empty() {
            let fp = ep.folder_path.trim_matches('/');
            let rp = ep.rel_path.trim_matches('/');
            let matches_folder = fp == folder_filter
                || fp.starts_with(&format!("{folder_filter}/"))
                || fp.ends_with(&format!("/{folder_filter}"))
                || rp.starts_with(&format!("{folder_filter}/"));
            if !matches_folder {
                continue;
            }
        }
        if opts.run_saved_cases && !ep.cases.is_empty() {
            for c in &ep.cases {
                works.push(TargetWork {
                    endpoint: apply_saved_case(ep, c),
                    case_name: if c.name.is_empty() {
                        c.id.clone()
                    } else {
                        c.name.clone()
                    },
                    case_vars: c.variables.clone(),
                });
            }
        } else {
            works.push(TargetWork {
                endpoint: ep.clone(),
                case_name: "Default".to_owned(),
                case_vars: BTreeMap::new(),
            });
        }
    }

    let dataset_rows = parse_dataset(&opts.dataset_text)?;
    let iterations = dataset_rows.len() as u32;
    let concurrency = opts.concurrency.min(32);

    let mut all_items: Vec<RunnerItemResult> = Vec::new();

    if concurrency <= 1 {
        // Sequential execution: extracted variables chain across steps within each iteration!
        for (row_idx, row_vars) in dataset_rows.iter().enumerate() {
            let iter_num = (row_idx + 1) as u32;
            let mut chained_vars = row_vars.clone();

            for work in &works {
                let mut extra_vars = work.case_vars.clone();
                for (k, v) in &chained_vars {
                    extra_vars.insert(k.clone(), v.clone());
                }
                let (item, extracted) = run_single_work(
                    &opts.root_path,
                    &project.id,
                    &env_id,
                    work,
                    extra_vars,
                    iter_num,
                )
                .await;
                for (k, v) in extracted {
                    chained_vars.insert(k, v);
                }
                all_items.push(item);
            }
        }
    } else {
        // Concurrent worker pool bounded by Semaphore
        let sem = Arc::new(Semaphore::new(concurrency as usize));
        let mut futures = Vec::new();
        for (row_idx, row_vars) in dataset_rows.iter().enumerate() {
            let iter_num = (row_idx + 1) as u32;
            for work in &works {
                let permit_sem = sem.clone();
                let root_path = opts.root_path.clone();
                let project_id = project.id.clone();
                let env_id_clone = env_id.clone();
                let ep = work.endpoint.clone();
                let case_name = work.case_name.clone();
                let mut extra_vars = work.case_vars.clone();
                for (k, v) in row_vars {
                    extra_vars.insert(k.clone(), v.clone());
                }
                futures.push(async move {
                    let _permit = permit_sem.acquire_owned().await.ok();
                    let temp_work = TargetWork {
                        endpoint: ep,
                        case_name,
                        case_vars: BTreeMap::new(),
                    };
                    let (item, _) = run_single_work(
                        &root_path,
                        &project_id,
                        &env_id_clone,
                        &temp_work,
                        extra_vars,
                        iter_num,
                    )
                    .await;
                    item
                });
            }
        }
        all_items = join_all(futures).await;
    }

    let mut passed = 0u32;
    let mut failed = 0u32;
    let mut durations: Vec<u64> = Vec::with_capacity(all_items.len());
    for item in &all_items {
        if item.passed {
            passed += 1;
        } else {
            failed += 1;
        }
        durations.push(item.duration_ms);
    }

    durations.sort_unstable();
    let avg_ms = if durations.is_empty() {
        0
    } else {
        durations.iter().sum::<u64>() / durations.len() as u64
    };
    let p50_ms = percentile(&durations, 50.0);
    let p95_ms = percentile(&durations, 95.0);
    let p99_ms = percentile(&durations, 99.0);

    Ok(CollectionRunReport {
        total: all_items.len() as u32,
        passed,
        failed,
        total_duration_ms: start.elapsed().as_millis() as u64,
        avg_ms,
        p50_ms,
        p95_ms,
        p99_ms,
        iterations,
        items: all_items,
    })
}

fn percentile(sorted: &[u64], pct: f64) -> u64 {
    if sorted.is_empty() {
        return 0;
    }
    let idx = ((pct / 100.0) * (sorted.len() as f64 - 1.0)).round() as usize;
    sorted[idx.min(sorted.len() - 1)]
}

async fn run_single_work(
    root_path: &str,
    project_id: &str,
    env_id: &str,
    work: &TargetWork,
    extra_vars: BTreeMap<String, String>,
    iteration: u32,
) -> (RunnerItemResult, Vec<(String, String)>) {
    let ep = &work.endpoint;
    let req_opts = ExecuteRequestOptions {
        project_root: root_path.to_owned(),
        project_id: project_id.to_owned(),
        env_id: env_id.to_owned(),
        endpoint: ep.clone(),
        extra_vars,
        injected_mcp_tools: Vec::new(),
    };

    let res = if ep.kind == ProtocolKind::Grpc {
        engine::grpc::execute_grpc_unary(req_opts).await
    } else {
        engine::http::execute_http(req_opts).await
    };

    match res {
        Ok(u) => {
            let status_ok = (ep.kind == ProtocolKind::Grpc && u.status_code == 0)
                || (ep.kind == ProtocolKind::Http && (200..400).contains(&u.status_code));
            let assertions_ok = u.assertions.iter().all(|a| a.passed);
            // If explicit assertions exist, honor them even for expected 4xx negative cases;
            // otherwise require HTTP 2xx-3xx or gRPC 0 (OK).
            let all_ok = if u.assertions.is_empty() {
                status_ok
            } else {
                assertions_ok
            };
            let extracted: Vec<(String, String)> = u
                .extracted_vars
                .iter()
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
            (
                RunnerItemResult {
                    rel_path: ep.rel_path.clone(),
                    name: ep.name.clone(),
                    case_name: work.case_name.clone(),
                    iteration,
                    passed: all_ok,
                    status_code: u.status_code,
                    duration_ms: u.timing.total_us / 1000,
                    error: String::new(),
                    assertions: u.assertions,
                },
                extracted,
            )
        }
        Err(err) => (
            RunnerItemResult {
                rel_path: ep.rel_path.clone(),
                name: ep.name.clone(),
                case_name: work.case_name.clone(),
                iteration,
                passed: false,
                status_code: 0,
                duration_ms: 0,
                error: err,
                assertions: Vec::new(),
            },
            Vec::new(),
        ),
    }
}
