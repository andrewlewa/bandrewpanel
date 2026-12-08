use std::net::ToSocketAddrs;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};
use sha2::Digest;

use crate::error::{AgentError, AgentResult};
use crate::util;
use crate::AppState;

fn backup_root(state: &AppState, username: &str) -> PathBuf {
    state.config.backup_dir.join(username)
}

fn safe_backup_path(state: &AppState, username: &str, raw: &str) -> AgentResult<PathBuf> {
    let root = backup_root(state, username);
    let candidate = PathBuf::from(raw);
    if !candidate.is_absolute() {
        return Err(AgentError::bad_request(
            "invalid_path",
            "Backup path must be absolute",
        ));
    }
    let root_real = root.canonicalize().unwrap_or(root);
    let candidate_real = candidate
        .canonicalize()
        .map_err(|_| AgentError::not_found("Backup file not found"))?;
    if !candidate_real.starts_with(&root_real) {
        return Err(AgentError::forbidden(
            "Backup path is outside the account backup directory",
        ));
    }
    Ok(candidate_real)
}

pub async fn create(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let home = util::account_home(state, &username)?;
    let kind = params
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("full")
        .to_string();
    if !["full", "files"].contains(&kind.as_str()) {
        return Err(AgentError::unsupported(
            "Only full and files backups are supported by this agent build",
        ));
    }
    let (uid, gid) = util::uid_gid(&username)?;
    let _ = uid;
    let _ = gid;
    let root = backup_root(state, &username);
    tokio::fs::create_dir_all(&root).await?;
    let stamp = chrono::Utc::now().format("%Y%m%d-%H%M%S").to_string();
    let file = root.join(format!("{username}-{kind}-{stamp}.tar.gz"));

    let args = vec![
        "-czf".to_string(),
        file.to_string_lossy().to_string(),
        "--warning=no-file-changed".to_string(),
        "--exclude=.bpanel-trash".to_string(),
        "-C".to_string(),
        state.config.home_root.to_string_lossy().to_string(),
        username.clone(),
    ];
    let out = util::run("tar", args).await?;
    if !out.status.success() {
        let _ = tokio::fs::remove_file(&file).await;
        return Err(AgentError::internal(format!(
            "Backup failed: {}",
            util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 700)
        )));
    }
    let bytes = tokio::fs::read(&file).await.map_err(util::friendly_io)?;
    let checksum = hex::encode(sha2::Sha256::digest(&bytes));
    let size = bytes.len() as u64;
    use std::os::unix::fs::PermissionsExt;
    let _ = tokio::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).await;
    let _ = uid;
    let _ = gid;
    Ok(json!({
        "path": file,
        "filename": file.file_name().and_then(|n| n.to_str()).unwrap_or(""),
        "size_bytes": size,
        "sha256": checksum,
        "kind": kind,
        "home": home,
    }))
}

pub async fn restore(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let home = util::account_home(state, &username)?;
    let path = safe_backup_path(state, &username, &util::str_param(&params, "path")?)?;
    let (uid, gid) = util::uid_gid(&username)?;
    let out = util::run(
        "tar",
        [
            "-xzf",
            path.to_string_lossy().as_ref(),
            "-C",
            home.to_string_lossy().as_ref(),
            "--no-same-owner",
            "--warning=no-file-changed",
        ],
    )
    .await?;
    if !out.status.success() {
        return Err(AgentError::internal(format!(
            "Restore failed: {}",
            util::truncate(
                &format!(
                    "{}{}",
                    String::from_utf8_lossy(&out.stdout),
                    String::from_utf8_lossy(&out.stderr)
                ),
                800
            )
        )));
    }
    chown_tree(&home, uid, gid);
    Ok(json!({ "restored": true, "path": path, "username": username }))
}

fn chown_tree(path: &Path, uid: u32, gid: u32) {
    util::chown_best_effort(path, uid, gid);
    if path.is_dir() {
        if let Ok(rd) = std::fs::read_dir(path) {
            for e in rd.flatten() {
                chown_tree(&e.path(), uid, gid);
            }
        }
    }
}

pub async fn list(state: &AppState, params: Value) -> AgentResult<Value> {
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let root = backup_root(state, &username);
    let mut items = Vec::new();
    if let Ok(mut rd) = tokio::fs::read_dir(&root).await {
        while let Ok(Some(entry)) = rd.next_entry().await {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("gz") {
                continue;
            }
            let meta = entry.metadata().await.ok();
            items.push(json!({
                "path": path,
                "filename": path.file_name().and_then(|n| n.to_str()).unwrap_or(""),
                "size_bytes": meta.as_ref().map(|m| m.len()).unwrap_or(0),
                "modified": meta.and_then(|m| m.modified().ok()).map(|t| chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339()).unwrap_or_default(),
            }));
        }
    }
    items.sort_by(|a, b| {
        b["modified"]
            .as_str()
            .unwrap_or("")
            .cmp(a["modified"].as_str().unwrap_or(""))
    });
    Ok(json!({ "items": items }))
}

pub async fn delete(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let path = safe_backup_path(state, &username, &util::str_param(&params, "path")?)?;
    tokio::fs::remove_file(&path)
        .await
        .map_err(util::friendly_io)?;
    Ok(json!({ "deleted": true, "path": path }))
}

pub async fn download_path(
    state: &AppState,
    username: &str,
    filename: &str,
) -> AgentResult<PathBuf> {
    if !filename
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(AgentError::bad_request(
            "invalid_filename",
            "Invalid backup filename",
        ));
    }
    let root = backup_root(state, &username);
    let path = root.join(filename);
    if !path.exists() {
        return Err(AgentError::not_found("Backup not found"));
    }
    Ok(path)
}

/// Reject loopback, private, link-local and metadata endpoints so rclone cannot
/// be used as an SSRF primitive from a tenant backup job.
fn endpoint_is_public(value: &str) -> bool {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.contains(' ') {
        return false;
    }
    let without_scheme = trimmed.split("://").last().unwrap_or(trimmed);
    let authority = without_scheme.split('/').next().unwrap_or("");
    let host = if authority.starts_with('[') {
        authority
            .split(']')
            .next()
            .unwrap_or("")
            .trim_start_matches('[')
    } else {
        authority
            .rsplit_once(':')
            .map(|(h, _)| h)
            .unwrap_or(authority)
    };
    if host.is_empty() || host.eq_ignore_ascii_case("localhost") {
        return false;
    }
    let Ok(addrs) = (host, 0).to_socket_addrs() else {
        return false;
    };
    let mut any = false;
    for addr in addrs {
        any = true;
        let ip = addr.ip();
        if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() {
            return false;
        }
        match ip {
            std::net::IpAddr::V4(v4) => {
                if v4.is_private() || v4.is_link_local() || v4.is_broadcast() {
                    return false;
                }
            }
            std::net::IpAddr::V6(v6) => {
                if v6.is_unique_local() || v6.is_unicast_link_local() {
                    return false;
                }
            }
        }
    }
    any
}

pub async fn remote_put(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    if !util::command_exists("rclone") {
        return Err(AgentError::unsupported(
            "rclone is not installed on this node",
        ));
    }
    let source = util::str_param(&params, "source")?;
    let source_path = PathBuf::from(&source);
    let backup_root = state
        .config
        .backup_dir
        .canonicalize()
        .unwrap_or_else(|_| state.config.backup_dir.clone());
    let real_source = source_path
        .canonicalize()
        .map_err(|_| AgentError::bad_request("invalid_source", "Backup file cannot be resolved"))?;
    if !real_source.is_file() || !real_source.starts_with(&backup_root) {
        return Err(AgentError::bad_request(
            "invalid_source",
            "Backup file must exist inside the backup directory",
        ));
    }
    // The resolved path is what rclone receives, so `..` cannot escape the
    // backup root or hand it /etc/shadow.
    let source = real_source.to_string_lossy().to_string();
    for key in ["host", "url"] {
        if let Some(value) = params.get(key).and_then(|v| v.as_str()) {
            if !endpoint_is_public(value) {
                return Err(AgentError::bad_request(
                    "invalid_endpoint",
                    "Backup destination must be a public host",
                ));
            }
        }
    }
    let file_name = source_path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| AgentError::bad_request("invalid_source", "Backup file name is invalid"))?;
    let kind = util::str_param(&params, "kind")?;
    let mut lines: Vec<String> = vec!["[dest]".into()];
    let mut remote_path = String::new();
    let mut push = |key: &str, value: &str| -> AgentResult<()> {
        if value.chars().any(|c| c == '\n' || c == '\r') {
            return Err(AgentError::bad_request(
                "invalid_config",
                "Destination configuration contains invalid characters",
            ));
        }
        lines.push(format!("{key} = {value}"));
        Ok(())
    };
    match kind.as_str() {
        "s3" => {
            push("type", "s3")?;
            push(
                "provider",
                params
                    .get("provider")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Other"),
            )?;
            push("access_key_id", &util::str_param(&params, "access_key")?)?;
            push(
                "secret_access_key",
                &util::str_param(&params, "secret_key")?,
            )?;
            if let Some(endpoint) = params.get("endpoint").and_then(|v| v.as_str()) {
                push("endpoint", endpoint)?;
            }
            let bucket = util::str_param(&params, "bucket")?;
            let prefix = params
                .get("prefix")
                .and_then(|v| v.as_str())
                .unwrap_or("bpanel");
            if !prefix
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "/._-".contains(c))
                || prefix.contains("..")
            {
                return Err(AgentError::bad_request(
                    "invalid_prefix",
                    "Destination prefix is invalid",
                ));
            }
            remote_path = format!("dest:{}/{}/{}", bucket, prefix.trim_matches('/'), file_name);
        }
        "sftp" | "ftp" => {
            push("type", if kind == "sftp" { "sftp" } else { "ftp" })?;
            push("host", &util::str_param(&params, "host")?)?;
            push("user", &util::str_param(&params, "user")?)?;
            push("pass", &util::str_param(&params, "password")?)?;
            let path = params
                .get("path")
                .and_then(|v| v.as_str())
                .unwrap_or("bpanel");
            if !path
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "/._-".contains(c))
                || path.contains("..")
            {
                return Err(AgentError::bad_request(
                    "invalid_path",
                    "Destination path is invalid",
                ));
            }
            remote_path = format!("dest:{}/{}", path.trim_matches('/'), file_name);
        }
        "webdav" => {
            push("type", "webdav")?;
            push("url", &util::str_param(&params, "url")?)?;
            push("vendor", "other")?;
            push("user", &util::str_param(&params, "user")?)?;
            push("pass", &util::str_param(&params, "password")?)?;
            let path = params
                .get("path")
                .and_then(|v| v.as_str())
                .unwrap_or("bpanel");
            remote_path = format!("dest:{}/{}", path.trim_matches('/'), file_name);
        }
        _ => {
            return Err(AgentError::bad_request(
                "invalid_kind",
                "Backup destination must be s3, sftp, ftp or webdav",
            ))
        }
    }
    let config_text = lines.join("\n") + "\n";
    let config_path = PathBuf::from(format!(
        "/root/.config/rclone-bpanel-{}.conf",
        uuid::Uuid::new_v4()
    ));
    util::write_atomic(&config_path, config_text.as_bytes(), 0o600).await?;
    let result = util::run(
        "rclone",
        [
            "copyto",
            source.as_str(),
            remote_path.as_str(),
            "--config",
            config_path.to_string_lossy().as_ref(),
            "--no-traverse",
        ],
    )
    .await;
    let _ = tokio::fs::remove_file(&config_path).await;
    let out = result?;
    if !out.status.success() {
        return Err(AgentError::internal(format!(
            "rclone failed: {}",
            util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 900)
        )));
    }
    Ok(
        json!({ "uploaded": true, "destination": remote_path, "bytes": std::fs::metadata(&source).map(|m| m.len()).unwrap_or(0) }),
    )
}
