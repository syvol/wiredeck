//! Standalone CI/CD CLI binary (`wiredeck-cli`) sharing the native Rust core directly.
//!
//! Usage:
//!   wiredeck-cli run <project_dir> [--env <id>] [--folder <prefix>] [--concurrency <n>] [--data <csv_or_json_file>] [--cases] [--json]
//!   wiredeck-cli export <project_dir> [--format markdown|openapi|html] [--out <file>]
//!   wiredeck-cli import <project_dir> --format <openapi|postman|mcp> --file <path>

use std::{env, fs, path::Path, process};

use wiredeck_native::{engine, interop, model::CollectionRunOptions, runner, workspace};

fn print_usage() {
    println!(
        "wiredeck-cli — Headless multi-protocol API runner & doc exporter (CI/CD)\n\n\
         USAGE:\n\
         \x20 wiredeck-cli run <project_dir> [--env <env>] [--folder <prefix>] [--concurrency <n>] [--data <csv|json>] [--cases] [--json]\n\
         \x20 wiredeck-cli export <project_dir> [--format markdown|openapi|html] [--out <file>]\n\
         \x20 wiredeck-cli import <project_dir> --format <openapi|postman|mcp> --file <input_file>\n"
    );
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.is_empty() || matches!(args[0].as_str(), "-h" | "--help" | "help") {
        print_usage();
        return;
    }

    let code = match args[0].as_str() {
        "run" => cmd_run(&args[1..]),
        "export" => cmd_export(&args[1..]),
        "import" => cmd_import(&args[1..]),
        other => {
            eprintln!("Unknown subcommand: {other}");
            print_usage();
            2
        }
    };
    process::exit(code);
}

fn cmd_run(args: &[String]) -> i32 {
    let Some(project_dir) = args.first().filter(|a| !a.starts_with('-')) else {
        eprintln!("Missing <project_dir> argument");
        print_usage();
        return 2;
    };

    let mut env_id = String::new();
    let mut folder_filter = String::new();
    let mut concurrency: u32 = 1;
    let mut data_file: Option<String> = None;
    let mut run_saved_cases = false;
    let mut json_output = false;

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--env" | "-e" => {
                if let Some(v) = args.get(i + 1) {
                    env_id = v.clone();
                    i += 2;
                    continue;
                }
            }
            "--folder" | "-f" => {
                if let Some(v) = args.get(i + 1) {
                    folder_filter = v.clone();
                    i += 2;
                    continue;
                }
            }
            "--concurrency" | "-c" => {
                if let Some(v) = args.get(i + 1) {
                    concurrency = v.parse::<u32>().unwrap_or(1);
                    i += 2;
                    continue;
                }
            }
            "--data" | "-d" => {
                if let Some(v) = args.get(i + 1) {
                    data_file = Some(v.clone());
                    i += 2;
                    continue;
                }
            }
            "--cases" => {
                run_saved_cases = true;
            }
            "--json" => {
                json_output = true;
            }
            other => {
                eprintln!("Unknown option: {other}");
                return 2;
            }
        }
        i += 1;
    }

    let dataset_text = match data_file {
        Some(path) => match fs::read_to_string(&path) {
            Ok(s) => s,
            Err(e) => {
                eprintln!("Failed to read dataset `{path}`: {e}");
                return 2;
            }
        },
        None => String::new(),
    };

    let opts = CollectionRunOptions {
        root_path: project_dir.clone(),
        env_id,
        folder_filter,
        concurrency,
        dataset_text,
        run_saved_cases,
    };

    let result = engine::runtime_handle().block_on(runner::execute_collection_run(opts));
    match result {
        Ok(report) => {
            if json_output {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&report).unwrap_or_else(|_| "{}".to_owned())
                );
            } else {
                println!(
                    "Wiredeck CI Runner — {} passed / {} total (iterations: {}, wall: {}ms)",
                    report.passed, report.total, report.iterations, report.total_duration_ms
                );
                println!(
                    "Latency: avg={}ms  p50={}ms  p95={}ms  p99={}ms",
                    report.avg_ms, report.p50_ms, report.p95_ms, report.p99_ms
                );
                for item in &report.items {
                    let badge = if item.passed { "PASS" } else { "FAIL" };
                    println!(
                        "  [{badge}] iter={} {} [{}] status={} {}ms{}",
                        item.iteration,
                        item.name,
                        item.case_name,
                        item.status_code,
                        item.duration_ms,
                        if item.error.is_empty() {
                            String::new()
                        } else {
                            format!(" error={}", item.error)
                        }
                    );
                }
            }
            if report.failed == 0 { 0 } else { 1 }
        }
        Err(err) => {
            eprintln!("Runner error: {err}");
            1
        }
    }
}

fn cmd_export(args: &[String]) -> i32 {
    let Some(project_dir) = args.first().filter(|a| !a.starts_with('-')) else {
        eprintln!("Missing <project_dir> argument");
        print_usage();
        return 2;
    };

    let mut format = String::from("markdown");
    let mut out_path: Option<String> = None;
    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--format" | "-f" => {
                if let Some(v) = args.get(i + 1) {
                    format = v.to_ascii_lowercase();
                    i += 2;
                    continue;
                }
            }
            "--out" | "-o" => {
                if let Some(v) = args.get(i + 1) {
                    out_path = Some(v.clone());
                    i += 2;
                    continue;
                }
            }
            other => {
                eprintln!("Unknown option: {other}");
                return 2;
            }
        }
        i += 1;
    }

    let project = match workspace::load_project(Path::new(project_dir), None) {
        Ok(p) => p,
        Err(e) => {
            eprintln!("Failed to load project `{project_dir}`: {e}");
            return 1;
        }
    };

    let content = match format.as_str() {
        "markdown" | "md" => interop::export_markdown_doc(&project),
        "openapi" | "oas" | "yaml" => interop::export_openapi_doc(&project),
        "html" => interop::export_html_doc(&project),
        other => {
            eprintln!("Unsupported export format `{other}` (use markdown | openapi | html)");
            return 2;
        }
    };

    if let Some(dest) = out_path {
        match workspace::write_export_file(Path::new(project_dir), &dest, &content) {
            Ok(written) => {
                println!("Exported {format} documentation to {written}");
                0
            }
            Err(e) => {
                eprintln!("Failed to write export file: {e}");
                1
            }
        }
    } else {
        print!("{content}");
        0
    }
}

fn cmd_import(args: &[String]) -> i32 {
    let Some(project_dir) = args.first().filter(|a| !a.starts_with('-')) else {
        eprintln!("Missing <project_dir> argument");
        print_usage();
        return 2;
    };

    let mut format = String::new();
    let mut file_path = String::new();
    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--format" | "-f" => {
                if let Some(v) = args.get(i + 1) {
                    format = v.to_ascii_lowercase();
                    i += 2;
                    continue;
                }
            }
            "--file" | "-i" => {
                if let Some(v) = args.get(i + 1) {
                    file_path = v.clone();
                    i += 2;
                    continue;
                }
            }
            other => {
                eprintln!("Unknown option: {other}");
                return 2;
            }
        }
        i += 1;
    }

    if format.is_empty() || file_path.is_empty() {
        eprintln!("Both --format <openapi|postman|mcp> and --file <path> are required");
        return 2;
    }
    let raw = match fs::read_to_string(&file_path) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("Failed to read `{file_path}`: {e}");
            return 1;
        }
    };
    let root = Path::new(project_dir);
    let res = match format.as_str() {
        "openapi" => interop::import_openapi(root, &raw),
        "postman" | "apifox" => interop::import_postman_or_apifox(root, &raw),
        "mcp" => interop::import_mcp_servers_json(root, &raw),
        other => {
            eprintln!("Unsupported import format `{other}`");
            return 2;
        }
    };
    match res {
        Ok(paths) => {
            println!("Imported {} assets:", paths.len());
            for p in paths {
                println!("  - {p}");
            }
            0
        }
        Err(e) => {
            eprintln!("Import failed: {e}");
            1
        }
    }
}
