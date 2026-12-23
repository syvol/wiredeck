//! Edit only persisted endpoints. Validate the whole selection before touching any files.
use super::{
    EndpointStatus, ProjectData, get_cached_or_load_project, invalidate_project_cache,
    load_project, validate_folder_rel_path,
};
use crate::{i18n::tr, storage};
use serde_yaml_ng::Value;
use std::{
    collections::HashSet,
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

enum Change {
    Status(String),
    Move(PathBuf),
    Delete,
    RemoveDirectory,
}

struct Edit {
    source: PathBuf,
    original: String,
    change: Change,
}

// Keep comments, unknown extension keys, ordering and line endings in ordinary project YAML.
// For flow mappings and quoted keys, fall back to the YAML tree, never the reduced editor model.
fn with_status(raw: &str, status: EndpointStatus) -> Result<String, String> {
    let mut expected: Value = serde_yaml_ng::from_str(raw).map_err(|e| e.to_string())?;
    let map = expected
        .as_mapping_mut()
        .ok_or_else(|| tr("接口 YAML 格式无效", "Invalid endpoint YAML").to_owned())?;
    let key = Value::String("status".into());
    let value = Value::String(status.as_str().into());
    if map.get(&key) == Some(&value) {
        return Ok(raw.to_owned());
    }
    let has_status = map.insert(key, value).is_some();
    let candidate = if has_status {
        static LINE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
            regex::Regex::new(r#"(?m)^(status[ \t]*:[ \t]*)(['"]?)[a-z]+['"]?"#).unwrap()
        });
        LINE.replace(raw, format!("$1${{2}}{}$2", status.as_str()))
            .into_owned()
    } else {
        let nl = if raw.contains("\r\n") { "\r\n" } else { "\n" };
        format!(
            "{raw}{}status: {}{nl}",
            if raw.ends_with('\n') { "" } else { nl },
            status.as_str()
        )
    };
    if serde_yaml_ng::from_str::<Value>(&candidate).ok().as_ref() == Some(&expected) {
        return Ok(candidate);
    }
    serde_yaml_ng::to_string(&expected).map_err(|e| e.to_string())
}

fn replace_text(path: &Path, content: &str) -> io::Result<()> {
    let temp = path.with_file_name(format!(".wiredeck-{}.tmp", uuid::Uuid::new_v4()));
    let mut file = fs::File::create_new(&temp)?;
    let result = (|| {
        file.write_all(content.as_bytes())?;
        file.set_permissions(fs::metadata(path)?.permissions())?;
        drop(file);
        fs::rename(&temp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

// Unlike rename on Unix, a hard link cannot overwrite a target created after preflight.
fn move_file(from: &Path, to: &Path) -> io::Result<()> {
    fs::hard_link(from, to)?;
    if let Err(err) = fs::remove_file(from) {
        let _ = fs::remove_file(to);
        return Err(err);
    }
    Ok(())
}

impl Edit {
    fn apply(&self) -> io::Result<()> {
        match &self.change {
            Change::Status(next) => replace_text(&self.source, next),
            Change::Move(dest) => move_file(&self.source, dest),
            Change::Delete => fs::remove_file(&self.source),
            Change::RemoveDirectory => fs::remove_dir(&self.source),
        }
    }

    fn undo(&self) -> io::Result<()> {
        match &self.change {
            Change::Status(_) => replace_text(&self.source, &self.original),
            Change::Move(dest) => move_file(dest, &self.source),
            Change::RemoveDirectory => fs::create_dir(&self.source),
            Change::Delete => {
                fs::File::create_new(&self.source)?.write_all(self.original.as_bytes())
            }
        }
    }
}

pub fn batch_edit_endpoints(
    root: &Path,
    paths: &[String],
    action: &str,
    value: &str,
    env: &str,
) -> Result<ProjectData, String> {
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    let project = get_cached_or_load_project(&root, Some(env))?;
    let edits = plan_endpoints(&root, &project, paths, action, value)?;
    apply_edits(&root, edits, env)
}

fn plan_endpoints(
    root: &Path,
    project: &ProjectData,
    paths: &[String],
    action: &str,
    value: &str,
) -> Result<Vec<Edit>, String> {
    let selected: HashSet<_> = paths.iter().collect();
    let known: HashSet<_> = project.endpoints.iter().map(|ep| &ep.rel_path).collect();
    if paths.is_empty() || selected.len() != paths.len() || !selected.is_subset(&known) {
        return Err(tr(
            "接口列表已变化，请刷新后重试",
            "Endpoint list changed. Refresh and try again.",
        )
        .into());
    }
    let mut status = None;
    let mut destination = None;
    match action {
        "status" => {
            status = Some(
                serde_json::from_value::<EndpointStatus>(value.into())
                    .map_err(|e| e.to_string())?,
            );
        }
        "move" => {
            let folder = validate_folder_rel_path(value, false)?;
            let dest = root.join(&folder);
            if folder != value || !dest.is_dir() || dest.canonicalize().ok().as_ref() != Some(&dest)
            {
                return Err(tr("目标目录无效", "Invalid destination folder").into());
            }
            destination = Some(dest);
        }
        "delete" if value.is_empty() => {}
        _ => return Err(tr("无效的批量操作", "Invalid bulk action").into()),
    }

    let drafts = if status.is_none() {
        for ep in &project.endpoints {
            if action == "delete" && selected.contains(&ep.rel_path) {
                continue;
            }
            if let Some(mount) = ep
                .ai_mcp_mounts
                .iter()
                .find(|m| selected.contains(&m.mcp_rel_path))
            {
                return Err(format!(
                    "{} {} → {}",
                    tr("请先解除 MCP 挂载", "Detach the MCP server first"),
                    ep.name,
                    mount.mcp_rel_path
                ));
            }
        }
        storage::with_storage(|db| db.endpoint_draft_paths(&project.id))?
    } else {
        HashSet::new()
    };

    let mut edits = Vec::new();
    let mut targets = HashSet::new();
    for rel in paths {
        let source = root.join(rel);
        if !source.is_file() || source.canonicalize().ok().as_ref() != Some(&source) {
            return Err(format!(
                "{} {rel}",
                tr("接口路径无效", "Invalid endpoint path")
            ));
        }
        let original = fs::read_to_string(&source).map_err(|e| format!("{rel}: {e}"))?;
        let change = if let Some(status) = status {
            let next = with_status(&original, status)?;
            if next == original {
                continue;
            }
            Change::Status(next)
        } else if let Some(dir) = &destination {
            let file = source.file_name().unwrap();
            let target = dir.join(file);
            if target == source {
                continue;
            }
            let target_rel = format!("{value}/{}", file.to_string_lossy());
            if !targets.insert(target.clone())
                || target.try_exists().map_err(|e| e.to_string())?
                || drafts.contains(&target_rel)
            {
                return Err(format!(
                    "{} {target_rel}",
                    tr(
                        "目标已有同名文件或草稿",
                        "Destination file or draft already exists"
                    )
                ));
            }
            Change::Move(target)
        } else {
            Change::Delete
        };
        if drafts.contains(rel) {
            return Err(format!(
                "{} {rel}",
                tr("请先保存或丢弃接口草稿", "Save or discard drafts first")
            ));
        }
        edits.push(Edit {
            source,
            original,
            change,
        });
    }

    Ok(edits)
}

/// Folder deletion is independent of endpoint selection and always covers complete subtrees.
/// Plan exact files and remove empty directories bottom-up, never recursively erase unknown assets.
pub fn delete_folders(root: &Path, paths: &[String], env: &str) -> Result<ProjectData, String> {
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    let project = get_cached_or_load_project(&root, Some(env))?;
    let known: HashSet<_> = project.folders.iter().map(|f| &f.rel_path).collect();
    if paths.is_empty() {
        return Err(tr("未选择目录", "No folders selected").into());
    }
    for path in paths {
        if validate_folder_rel_path(path, true)? != *path || !known.contains(path) {
            return Err(format!(
                "{} {path}",
                tr("目录已变更，请刷新", "Folder changed. Refresh the project.")
            ));
        }
    }
    let roots: HashSet<_> = paths.iter().map(String::as_str).collect();
    let included = |path: &str| {
        path.match_indices('/')
            .any(|(i, _)| roots.contains(&path[..i]))
            || roots.contains(path)
    };
    let endpoints: Vec<_> = project
        .endpoints
        .iter()
        .filter(|ep| included(&ep.folder_path))
        .map(|ep| ep.rel_path.clone())
        .collect();
    let mut edits = if endpoints.is_empty() {
        Vec::new()
    } else {
        plan_endpoints(&root, &project, &endpoints, "delete", "")?
    };

    let mut folders: Vec<_> = project
        .folders
        .iter()
        .filter(|f| included(&f.rel_path))
        .map(|f| root.join(&f.rel_path))
        .collect();
    folders.sort_unstable_by(|a, b| b.cmp(a));
    let known_entries: HashSet<_> = edits
        .iter()
        .map(|edit| edit.source.clone())
        .chain(folders.iter().cloned())
        .collect();
    for dir in folders {
        if !dir.is_dir() || dir.canonicalize().ok().as_ref() != Some(&dir) {
            return Err(format!(
                "{} {}",
                tr("目录路径无效", "Invalid folder path"),
                dir.display()
            ));
        }
        for entry in fs::read_dir(&dir).map_err(|e| e.to_string())? {
            let path = entry.map_err(|e| e.to_string())?.path();
            if known_entries.contains(&path) {
                continue;
            }
            if path != dir.join("_folder.yaml") || !path.is_file() || path.is_symlink() {
                return Err(format!(
                    "{} {}",
                    tr("请先移出目录内的其他文件", "Move unrelated files out first"),
                    path.display()
                ));
            }
            let original = fs::read_to_string(&path).map_err(|e| e.to_string())?;
            edits.push(Edit {
                source: path,
                original,
                change: Change::Delete,
            });
        }
        edits.push(Edit {
            source: dir,
            original: String::new(),
            change: Change::RemoveDirectory,
        });
    }
    apply_edits(&root, edits, env)
}

fn apply_edits(root: &Path, edits: Vec<Edit>, env: &str) -> Result<ProjectData, String> {
    let mut applied = 0;
    let result = (|| {
        for edit in &edits {
            edit.apply()
                .map_err(|e| format!("{}: {e}", edit.source.display()))?;
            applied += 1;
        }
        load_project(root, Some(env))
    })();
    result.map_err(|mut error| {
        for edit in edits[..applied].iter().rev() {
            if let Err(e) = edit.undo() {
                error.push_str(&format!(
                    "\n{} {}: {e}",
                    tr("恢复失败", "Rollback failed"),
                    edit.source.display()
                ));
            }
        }
        invalidate_project_cache(root);
        error
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace;

    #[test]
    fn status_edit_preserves_comments_cases_and_unknown_fields() {
        let original =
            "# API\r\nstatus: 'designing' # WIP\r\nx-company: 42\r\ncases:\r\n- status: 201\r\n";
        assert_eq!(
            with_status(original, EndpointStatus::Released).unwrap(),
            original.replace("designing", "released")
        );
        let missing = "kind: http\nname: Example";
        assert_eq!(
            with_status(missing, EndpointStatus::Deprecated).unwrap(),
            "kind: http\nname: Example\nstatus: deprecated\n"
        );
    }

    #[test]
    fn empty_folders_survive_reload_and_only_selected_subtrees_are_removed() {
        let root = std::env::temp_dir().join(format!("wiredeck-folders-{}", uuid::Uuid::new_v4()));
        workspace::seed_demo_project(&root).unwrap();
        for folder in [
            "collections/inbox/empty",
            "collections/inbox_old",
            "collections/another",
        ] {
            fs::create_dir_all(root.join(folder)).unwrap();
        }
        let item = "collections/inbox/empty/test.http.yaml";
        fs::write(root.join(item), "kind: http\nname: Test\n").unwrap();
        let project = load_project(&root, Some("staging")).unwrap();
        batch_edit_endpoints(&root, &[item.into()], "delete", "", "staging").unwrap();
        let reloaded = load_project(&root, Some("staging")).unwrap();
        assert!(
            reloaded
                .folders
                .iter()
                .any(|folder| folder.rel_path == "collections/inbox/empty")
        );
        assert!(!root.join("collections/inbox/empty/_folder.yaml").exists());

        let selected = [
            "collections/inbox".into(),
            "collections/inbox/empty".into(),
            "collections/another".into(),
            "collections/order".into(),
        ];
        let unrelated = root.join("collections/another/readme.txt");
        fs::write(&unrelated, "keep").unwrap();
        assert!(delete_folders(&root, &selected, "staging").is_err());
        assert!(root.join("collections/inbox/empty").is_dir());
        assert_eq!(fs::read_to_string(&unrelated).unwrap(), "keep");
        fs::remove_file(unrelated).unwrap();

        let endpoint = "collections/order/create_order.http.yaml";
        storage::with_storage(|db| db.save_working_draft(&project.id, endpoint, "saved", "{}"))
            .unwrap();
        assert!(delete_folders(&root, &selected, "staging").is_err());
        storage::with_storage(|db| db.delete_working_draft(&project.id, endpoint, "saved"))
            .unwrap();
        let result = delete_folders(&root, &selected, "staging").unwrap();
        assert!(root.join("collections/inbox_old").is_dir());
        assert!(root.join("collections/ai").is_dir());
        assert!(!root.join("collections/inbox").exists());
        assert!(!root.join("collections/another").exists());
        assert!(!root.join("collections/order").exists());
        assert!(!result.endpoints.iter().any(|ep| ep.rel_path == endpoint));
        assert!(delete_folders(&root, &["collections".into()], "staging").is_err());
        assert!(delete_folders(&root, &["mcp".into()], "staging").is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn validates_all_paths_before_changes_and_rolls_back_failed_reload() {
        let root = std::env::temp_dir().join(format!("wiredeck-batch-{}", uuid::Uuid::new_v4()));
        workspace::seed_demo_project(&root).unwrap();
        let project = load_project(&root, Some("staging")).unwrap();
        let a = "collections/order/create_order.http.yaml";
        let b = "collections/order/order_events.ws.yaml";
        let original = fs::read(root.join(a)).unwrap();
        let other = fs::read(root.join(b)).unwrap();
        let edit = |paths: &[&str], action, value| {
            let paths = paths.iter().map(|s| s.to_string()).collect::<Vec<_>>();
            batch_edit_endpoints(&root, &paths, action, value, "staging")
        };

        assert!(edit(&[a, "project.yaml"], "delete", "").is_err());
        assert!(edit(&[a], "move", "collections/../schemas").is_err());
        assert!(edit(&[a, "mcp/order_tools.mcp.yaml"], "delete", "").is_err());
        let conflict = root.join("collections/ai/order_events.ws.yaml");
        fs::write(&conflict, "name: conflict").unwrap();
        assert!(edit(&[a, b], "move", "collections/ai").is_err());
        assert_eq!(fs::read_to_string(&conflict).unwrap(), "name: conflict");
        assert!(!root.join("collections/ai/create_order.http.yaml").exists());

        storage::with_storage(|db| db.save_working_draft(&project.id, b, "case1", "{}")).unwrap();
        assert!(edit(&[a, b], "delete", "").is_err());
        assert_eq!(fs::read(root.join(a)).unwrap(), original);
        storage::with_storage(|db| db.delete_working_draft(&project.id, b, "case1")).unwrap();

        // The selected endpoints are valid but loading the changed project fails.
        fs::write(root.join("project.yaml"), "name: [").unwrap();
        assert!(edit(&[a, b], "delete", "").is_err());
        assert_eq!(fs::read(root.join(a)).unwrap(), original);
        assert_eq!(fs::read(root.join(b)).unwrap(), other);
        fs::remove_dir_all(root).unwrap();
    }
}
