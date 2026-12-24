//! Apifox CLI 2.2 import protocol. Keep this separate from user requests:
//! no variable expansion, redirects, cookies, history or unverified TLS.
use crate::{
    engine::{http::send_single_http_hop, transport::resolve_effective_network},
    i18n::tr,
    storage,
};
use bytes::Bytes;
use serde_json::Value;

fn route(resource: &str, project: &str, branch: &str, write: bool) -> Result<String, String> {
    let invalid = || tr("Apifox 导出目标无效", "Invalid Apifox export destination").to_owned();
    if !write && project.is_empty() && branch.is_empty() {
        return match resource {
            "projects" => Ok("user-projects".into()),
            "teams" => Ok("user-teams".into()),
            _ => Err(invalid()),
        };
    }
    let id = project
        .parse::<u64>()
        .ok()
        .filter(|id| *id > 0)
        .ok_or_else(invalid)?;
    let branch = if branch.is_empty() {
        0
    } else {
        branch.parse::<u64>().map_err(|_| invalid())?
    };
    let mut path = match (resource, write) {
        ("import", true) => return Ok("import-data".into()),
        ("branches", false) => format!("projects/{id}/sprint-branches"),
        ("versions", false) => format!("projects/{id}/api-versions"),
        ("modules", false) => format!("projects/{id}/modules"),
        ("endpoints", false) => format!("projects/{id}/api-folders"),
        ("schemas", false) => "api-schema-folders".to_owned(),
        ("datasets", false) => format!("projects/{id}/test-data-folders"),
        _ => return Err(invalid()),
    };
    if branch > 0 {
        path.push_str(&format!("?branchId={branch}"));
    }
    Ok(path)
}

pub async fn request(
    token: &str,
    resource: &str,
    project: &str,
    branch: &str,
    payload: Option<String>,
) -> Result<String, String> {
    let write = payload.is_some();
    let path = route(resource, project, branch, write)?;
    if crate::apifox_token::headless() {
        return match resource {
            "projects" if token == "expired" => decode(401, "", token),
            "projects" => Ok(r#"[{"id":1,"name":"Storefront","teamId":10},{"id":2,"name":"Inventory","teamId":20}]"#.into()),
            "teams" => Ok(r#"[{"id":20,"name":"Warehouse"},{"id":10,"name":"Studio"}]"#.into()),
            "modules" => Ok(r#"[
                {"id":42,"name":"Inventory","moduleType":"NORMAL"},
                {"id":31,"name":"Store","moduleType":"DEFAULT"}
            ]"#.into()),
            "endpoints" => Ok(r#"[
                {"id":101,"name":"Sales","moduleId":31},
                {"id":102,"name":"Orders","parentId":101},
                {"id":103,"name":"Items","moduleId":42}
            ]"#.into()),
            "schemas" => Ok(r#"[
                {"id":201,"name":"Models","moduleId":31},
                {"id":202,"name":"Order","parentId":201,"moduleId":31},
                {"id":203,"name":"Item","moduleId":42}
            ]"#.into()),
            "import" => Err("Headless import disabled".into()),
            _ => Ok("[]".into()),
        };
    }
    let mut headers = vec![
        ("Authorization".into(), format!("Bearer {token}")),
        ("X-Apifox-Api-Version".into(), "2026-05-28".to_owned()),
        ("Accept".into(), "application/json".into()),
        ("Content-Type".into(), "application/json".into()),
    ];
    if !project.is_empty() {
        headers.push(("X-Project-Id".into(), project.to_owned()));
    }
    if !branch.is_empty() && branch != "0" {
        headers.push(("X-Branch-Id".into(), branch.to_owned()));
    }
    // The transport checks both the global flag and the per-request override.
    // An insecure setting used for debugging a local service must not apply here.
    let mut settings = storage::load_global_settings();
    settings.request.verify_ssl = true;
    let mut net = resolve_effective_network(None, &settings, 30_000);
    if write {
        net.timeout_ms = net.timeout_ms.max(90_000);
    }
    let response = send_single_http_hop(
        if write { "POST" } else { "GET" },
        &format!("https://api.apifox.com/api/v1/{path}"),
        &headers,
        Bytes::from(payload.unwrap_or_default()),
        &net,
        &settings,
    )
    .await?;
    decode(response.status_code, &response.body, token)
}

fn decode(status: i32, body: &str, token: &str) -> Result<String, String> {
    let parsed: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    if !(200..300).contains(&status) || parsed["success"] != true {
        let error = match status {
            401 => tr("令牌无效或已过期", "Invalid or expired token"),
            403 => tr(
                "令牌没有所需的项目或分支权限",
                "Insufficient project or branch permissions",
            ),
            429 => tr("请求过于频繁，请稍后再试", "Rate limited. Try again later."),
            _ => parsed["errorMessage"]
                .as_str()
                .or_else(|| parsed["message"].as_str())
                .unwrap_or(tr(
                    "请求失败或返回格式异常",
                    "Request failed or invalid response",
                )),
        };
        return Err(format!(
            "Apifox HTTP {status} · {}",
            error
                .replace(token, "***")
                .chars()
                .take(240)
                .collect::<String>()
        ));
    }
    Ok(parsed["data"].to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scopes_routes_and_separates_reads_from_writes() {
        assert_eq!(route("projects", "", "", false).unwrap(), "user-projects");
        assert_eq!(route("teams", "", "", false).unwrap(), "user-teams");
        assert!(route("teams", "", "", true).is_err());
        assert!(route("teams", "9", "", false).is_err());
        assert!(route("teams", "", "1", false).is_err());
        assert_eq!(
            route("schemas", "9", "123", false).unwrap(),
            "api-schema-folders?branchId=123"
        );
        assert_eq!(
            route("endpoints", "9", "", false).unwrap(),
            "projects/9/api-folders"
        );
        assert_eq!(route("import", "9", "123", true).unwrap(), "import-data");
        assert!(route("import", "", "", true).is_err());
        assert!(route("modules", "9", "", true).is_err());
        assert!(route("import", "9", "", false).is_err());
        assert!(route("modules", "../9", "", false).is_err());
        assert!(route("modules", "9", "1&x", false).is_err());
    }

    #[test]
    fn rejects_unexpected_envelopes_and_redacts_credentials() {
        let ok = r#"{"success":true,"data":[{"id":4}]}"#;
        assert_eq!(decode(200, ok, "secret").unwrap(), r#"[{"id":4}]"#);
        assert!(decode(302, ok, "secret").is_err());
        assert!(decode(200, "{}", "secret").is_err());
        assert!(
            !decode(
                200,
                r#"{"success":false,"message":"Bearer secret"}"#,
                "secret"
            )
            .unwrap_err()
            .contains("secret")
        );
    }
}
