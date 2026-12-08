use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use sha2::Digest;
use std::os::unix::fs::PermissionsExt;

use crate::error::{AgentError, AgentResult};
use crate::util;
use crate::AppState;

const MAX_READ_BYTES: u64 = 2 * 1024 * 1024;
const MAX_WRITE_BYTES: usize = 8 * 1024 * 1024;
const MAX_UPLOAD_BYTES: usize = 512 * 1024 * 1024;
const PROTECTED_ACCOUNT_DIRS: &[&str] = &["etc", "logs", "public_html", "tmp"];

fn protected_account_dir(home: &Path, target: &Path) -> Option<&'static str> {
    if target.parent() != Some(home) {
        return None;
    }
    let name = target.file_name()?.to_str()?;
    PROTECTED_ACCOUNT_DIRS
        .iter()
        .copied()
        .find(|protected| *protected == name)
}

fn owner_names(uid: u32, gid: u32) -> (String, String) {
    let passwd = std::fs::read_to_string("/etc/passwd").unwrap_or_default();
    let user = passwd
        .lines()
        .find_map(|l| {
            let f: Vec<&str> = l.split(':').collect();
            if f.len() > 2 && f[2].parse::<u32>().ok() == Some(uid) {
                Some(f[0].to_string())
            } else {
                None
            }
        })
        .unwrap_or_else(|| uid.to_string());
    let group = std::fs::read_to_string("/etc/group")
        .unwrap_or_default()
        .lines()
        .find_map(|l| {
            let f: Vec<&str> = l.split(':').collect();
            if f.len() > 2 && f[2].parse::<u32>().ok() == Some(gid) {
                Some(f[0].to_string())
            } else {
                None
            }
        })
        .unwrap_or_else(|| gid.to_string());
    (user, group)
}

fn perms_string(mode: u32) -> String {
    let bits = [
        (0o400, 'r'),
        (0o200, 'w'),
        (0o100, 'x'),
        (0o040, 'r'),
        (0o020, 'w'),
        (0o010, 'x'),
        (0o004, 'r'),
        (0o002, 'w'),
        (0o001, 'x'),
    ];
    bits.iter()
        .map(|(bit, ch)| if mode & bit != 0 { *ch } else { '-' })
        .collect()
}

fn mime_for(name: &str, is_dir: bool) -> &'static str {
    if is_dir {
        return "inode/directory";
    }
    match name
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "html" | "htm" => "text/html",
        "css" => "text/css",
        "js" | "mjs" => "application/javascript",
        "json" => "application/json",
        "php" => "application/x-httpd-php",
        "txt" | "md" | "log" | "conf" | "ini" | "yml" | "yaml" | "env" => "text/plain",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "pdf" => "application/pdf",
        "zip" => "application/zip",
        "gz" | "tgz" => "application/gzip",
        "tar" => "application/x-tar",
        "mp4" => "video/mp4",
        "mp3" => "audio/mpeg",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

fn entry_json(home: &Path, path: &Path) -> Value {
    use std::os::unix::fs::MetadataExt;
    let meta = std::fs::symlink_metadata(path);
    let (is_dir, is_symlink, size, mode, uid, gid, modified) = match &meta {
        Ok(m) => (
            m.is_dir(),
            m.file_type().is_symlink(),
            m.len(),
            m.permissions().mode() & 0o7777,
            m.uid(),
            m.gid(),
            m.modified().ok(),
        ),
        Err(_) => (false, false, 0, 0, 0, 0, None),
    };
    let (owner, group) = owner_names(uid, gid);
    let rel = path
        .strip_prefix(home)
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let modified = modified
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| {
            chrono::DateTime::from_timestamp(d.as_secs() as i64, 0)
                .map(|c| c.to_rfc3339())
                .unwrap_or_default()
        })
        .unwrap_or_default();
    let link_target = if is_symlink {
        std::fs::read_link(path)
            .ok()
            .map(|p| p.to_string_lossy().to_string())
    } else {
        None
    };
    json!({
        "name": path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
        "path": rel,
        "is_dir": is_dir,
        "is_symlink": is_symlink,
        "link_target": link_target,
        "size": size,
        "mode": format!("{:04o}", mode),
        "permissions": perms_string(mode),
        "owner": owner,
        "group": group,
        "modified": modified,
        "mime": mime_for(path.file_name().and_then(|n| n.to_str()).unwrap_or(""), is_dir),
    })
}

async fn context(state: &AppState, params: &Value) -> AgentResult<(String, PathBuf, PathBuf)> {
    let username = util::validate_username(&util::str_param(params, "username")?)?;
    let home = util::account_home(state, &username)?;
    let rel = params.get("path").and_then(|v| v.as_str()).unwrap_or("");
    let target = util::resolve_existing(&home, rel)
        .await
        .or_else(|_| Ok::<PathBuf, AgentError>(home.join(util::validate_rel_path(rel)?)))?;
    Ok((username, home, target))
}

pub async fn list(state: &AppState, params: Value) -> AgentResult<Value> {
    let (_, home, target) = context(state, &params).await?;
    let rel = params.get("path").and_then(|v| v.as_str()).unwrap_or("");
    let target = match util::resolve_existing(&home, rel).await {
        Ok(p) => p,
        Err(e) => return Err(e),
    };
    let meta = tokio::fs::metadata(&target)
        .await
        .map_err(util::friendly_io)?;
    if !meta.is_dir() {
        return Err(AgentError::bad_request(
            "not_a_directory",
            "That path is a file",
        ));
    }
    let show_hidden = params
        .get("show_hidden")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let mut dir = tokio::fs::read_dir(&target)
        .await
        .map_err(util::friendly_io)?;
    let mut items = Vec::new();
    while let Some(entry) = dir.next_entry().await.map_err(util::friendly_io)? {
        let name = entry.file_name().to_string_lossy().to_string();
        if !show_hidden && name.starts_with('.') {
            continue;
        }
        if items.len() >= 5000 {
            break;
        }
        items.push(entry_json(&home, &entry.path()));
    }
    items.sort_by(|a, b| {
        let ad = a["is_dir"].as_bool().unwrap_or(false);
        let bd = b["is_dir"].as_bool().unwrap_or(false);
        bd.cmp(&ad).then_with(|| {
            a["name"]
                .as_str()
                .unwrap_or("")
                .to_lowercase()
                .cmp(&b["name"].as_str().unwrap_or("").to_lowercase())
        })
    });
    let rel = target
        .strip_prefix(&home)
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    Ok(json!({
        "path": rel,
        "items": items,
        "truncated": items.len() >= 5000,
    }))
}

pub async fn stat(state: &AppState, params: Value) -> AgentResult<Value> {
    let (username, home, _) = context(state, &params).await?;
    let rel = params.get("path").and_then(|v| v.as_str()).unwrap_or("");
    let target = util::resolve_existing(&home, rel).await?;
    let mut data = entry_json(&home, &target);
    if target.is_file() {
        let bytes = tokio::fs::read(&target).await.map_err(util::friendly_io)?;
        data["sha256"] = json!(hex::encode(sha2::Sha256::digest(&bytes)));
        data["binary"] = json!(bytes.iter().take(8000).any(|b| *b == 0));
    }
    let _ = username;
    Ok(data)
}

pub async fn read(state: &AppState, params: Value) -> AgentResult<Value> {
    let (_, home, _) = context(state, &params).await?;
    let rel = util::str_param(&params, "path")?;
    let target = util::resolve_existing(&home, &rel).await?;
    let meta = tokio::fs::metadata(&target)
        .await
        .map_err(util::friendly_io)?;
    if meta.is_dir() {
        return Err(AgentError::bad_request(
            "is_directory",
            "That path is a directory",
        ));
    }
    if meta.len() > MAX_READ_BYTES {
        return Err(AgentError::bad_request(
            "file_too_large",
            format!(
                "Files larger than {} MB cannot be opened in the editor",
                MAX_READ_BYTES / 1024 / 1024
            ),
        ));
    }
    let bytes = tokio::fs::read(&target).await.map_err(util::friendly_io)?;
    if bytes.iter().take(8000).any(|b| *b == 0) {
        return Err(AgentError::bad_request(
            "binary_file",
            "This looks like a binary file. Download it instead.",
        ));
    }
    let content = String::from_utf8(bytes)
        .map_err(|_| AgentError::bad_request("invalid_utf8", "File is not valid UTF-8 text"))?;
    Ok(
        json!({ "path": rel, "content": content, "size": meta.len(), "mime": mime_for(&rel, false) }),
    )
}

pub async fn write(state: &AppState, params: Value) -> AgentResult<Value> {
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let home = util::account_home(state, &username)?;
    let rel = util::str_param(&params, "path")?;
    let content = params
        .get("content")
        .and_then(|v| v.as_str())
        .ok_or_else(|| AgentError::bad_request("missing_content", "content is required"))?;
    if content.len() > MAX_WRITE_BYTES {
        return Err(AgentError::bad_request(
            "file_too_large",
            "Editor content is too large",
        ));
    }
    let target = util::resolve_for_write(&home, &rel).await?;
    if crate::ops::sites::htaccess_validation_required(state)
        && crate::ops::sites::is_htaccess_path(&target)
    {
        crate::ops::htaccess_apply::validate_write(state, &username, &target, content)
            .map_err(|message| AgentError::bad_request("invalid_htaccess", message))?;
    }
    if target == home {
        return Err(AgentError::forbidden(
            "Refusing to overwrite the home directory",
        ));
    }
    if target.is_dir() {
        return Err(AgentError::bad_request(
            "is_directory",
            "That path is a directory",
        ));
    }
    let mode = if target.exists() {
        util::file_mode(&target)
    } else {
        0o644
    };
    util::write_atomic(&target, content.as_bytes(), mode).await?;
    let (uid, gid) = util::uid_gid(&username)?;
    util::set_owner(&target, uid, gid)?;
    if crate::ops::sites::htaccess_validation_required(state)
        && crate::ops::sites::is_htaccess_path(&target)
    {
        crate::ops::sites::refresh_htaccess(state, &target).await?;
    }
    Ok(entry_json(&home, &target))
}

pub async fn mkdir(state: &AppState, params: Value) -> AgentResult<Value> {
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let home = util::account_home(state, &username)?;
    let rel = util::str_param(&params, "path")?;
    let target = util::resolve_for_write(&home, &rel).await?;
    if target.exists() {
        return Err(AgentError::conflict("That directory already exists"));
    }
    tokio::fs::create_dir_all(&target)
        .await
        .map_err(util::friendly_io)?;
    let (uid, gid) = util::uid_gid(&username)?;
    let is_web_root = target == home.join("public_html");
    let target_gid = if is_web_root {
        util::group_gid("www-data").unwrap_or(gid)
    } else {
        gid
    };
    util::set_owner(&target, uid, target_gid)?;
    if is_web_root {
        tokio::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o750))
            .await
            .map_err(util::friendly_io)?;
    }
    Ok(entry_json(&home, &target))
}

pub async fn rename(state: &AppState, params: Value) -> AgentResult<Value> {
    let (username, home, _) = context(state, &params).await?;
    let from = util::str_param(&params, "from")?;
    let to = util::str_param(&params, "to")?;
    let src = util::resolve_existing(&home, &from).await?;
    if src == home {
        return Err(AgentError::forbidden(
            "The home directory cannot be renamed",
        ));
    }
    if let Some(protected) = protected_account_dir(&home, &src) {
        return Err(AgentError::forbidden(format!(
            "{protected} is a protected account directory"
        )));
    }
    let dst = util::resolve_for_write(&home, &to).await?;
    if dst.exists() {
        return Err(AgentError::conflict("The destination already exists"));
    }
    if crate::ops::sites::htaccess_validation_required(state)
        && crate::ops::sites::is_htaccess_path(&dst)
    {
        let data = tokio::fs::read(&src).await.map_err(|_| {
            AgentError::bad_request("invalid_htaccess", "The source must be a readable file")
        })?;
        let text = std::str::from_utf8(&data).map_err(|_| {
            AgentError::bad_request("invalid_htaccess", "The .htaccess file must be UTF-8 text")
        })?;
        crate::ops::htaccess_apply::validate_write(state, &username, &dst, text)
            .map_err(|message| AgentError::bad_request("invalid_htaccess", message))?;
    }
    tokio::fs::rename(&src, &dst)
        .await
        .map_err(util::friendly_io)?;
    let (uid, gid) = util::uid_gid(&username)?;
    util::set_owner(&dst, uid, gid)?;
    if crate::ops::sites::htaccess_validation_required(state)
        && (crate::ops::sites::is_htaccess_path(&src) || crate::ops::sites::is_htaccess_path(&dst))
    {
        crate::ops::sites::refresh_htaccess(state, &dst).await?;
    }
    Ok(entry_json(&home, &dst))
}

pub async fn copy(state: &AppState, params: Value) -> AgentResult<Value> {
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let home = util::account_home(state, &username)?;
    let from = util::str_param(&params, "from")?;
    let to = util::str_param(&params, "to")?;
    let src = util::resolve_existing(&home, &from).await?;
    let dst = util::resolve_for_write(&home, &to).await?;
    if dst.starts_with(&src) {
        return Err(AgentError::bad_request(
            "invalid_target",
            "Cannot copy a directory into itself",
        ));
    }
    if dst.exists() {
        return Err(AgentError::conflict("The destination already exists"));
    }
    if crate::ops::sites::htaccess_validation_required(state)
        && crate::ops::sites::is_htaccess_path(&dst)
    {
        let data = tokio::fs::read(&src).await.map_err(|_| {
            AgentError::bad_request("invalid_htaccess", "The source must be a readable file")
        })?;
        let text = std::str::from_utf8(&data).map_err(|_| {
            AgentError::bad_request("invalid_htaccess", "The .htaccess file must be UTF-8 text")
        })?;
        crate::ops::htaccess_apply::validate_write(state, &username, &dst, text)
            .map_err(|message| AgentError::bad_request("invalid_htaccess", message))?;
    }
    let src_clone = src.clone();
    let dst_clone = dst.clone();
    tokio::task::spawn_blocking(move || copy_recursive(&src_clone, &dst_clone))
        .await
        .map_err(|e| AgentError::internal(format!("copy failed: {e}")))??;
    let (uid, gid) = util::uid_gid(&username)?;
    chown_tree(&dst, uid, gid);
    if crate::ops::sites::htaccess_validation_required(state)
        && crate::ops::sites::is_htaccess_path(&dst)
    {
        crate::ops::sites::refresh_htaccess(state, &dst).await?;
    }
    Ok(entry_json(&home, &dst))
}

fn copy_recursive(src: &Path, dst: &Path) -> AgentResult<()> {
    if src.is_symlink() {
        let target = std::fs::read_link(src).map_err(util::friendly_io)?;
        std::os::unix::fs::symlink(target, dst).map_err(util::friendly_io)?;
        return Ok(());
    }
    if src.is_dir() {
        std::fs::create_dir_all(dst).map_err(util::friendly_io)?;
        for entry in std::fs::read_dir(src).map_err(util::friendly_io)? {
            let entry = entry.map_err(util::friendly_io)?;
            copy_recursive(&entry.path(), &dst.join(entry.file_name()))?;
        }
    } else {
        std::fs::copy(src, dst).map_err(util::friendly_io)?;
    }
    Ok(())
}

fn chown_tree(path: &Path, uid: u32, gid: u32) {
    // Never dereference symlinks: a tenant can plant `x -> /etc` in a copied or
    // extracted tree, and chown(2) would otherwise hand them ownership of the
    // target (root escalation).
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return;
    };
    util::chown_best_effort(path, uid, gid);
    if meta.file_type().is_dir() {
        if let Ok(rd) = std::fs::read_dir(path) {
            for e in rd.flatten() {
                chown_tree(&e.path(), uid, gid);
            }
        }
    }
}

pub async fn delete(state: &AppState, params: Value) -> AgentResult<Value> {
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let home = util::account_home(state, &username)?;
    let rel = util::str_param(&params, "path")?;
    let target = util::resolve_existing(&home, &rel).await?;
    if target == home {
        return Err(AgentError::forbidden(
            "The home directory cannot be deleted",
        ));
    }
    if let Some(protected) = protected_account_dir(&home, &target) {
        return Err(AgentError::forbidden(format!(
            "{protected} is a protected account directory"
        )));
    }
    let permanent = params
        .get("permanent")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let refresh_htaccess = crate::ops::sites::htaccess_validation_required(state)
        && crate::ops::sites::is_htaccess_path(&target);
    if permanent {
        remove_path(&target).await?;
        if refresh_htaccess {
            crate::ops::sites::refresh_htaccess(state, &target).await?;
        }
        return Ok(json!({ "deleted": true, "permanent": true, "path": rel }));
    }
    let trash = home.join(".bpanel-trash");
    let (uid, gid) = util::uid_gid(&username)?;
    util::ensure_dir_owned(&trash, uid, gid, 0o700).await?;
    let id = format!(
        "{}-{}",
        chrono::Utc::now().format("%Y%m%d%H%M%S"),
        &uuid::Uuid::new_v4().to_string()[..8]
    );
    let dest = trash.join(&id);
    tokio::fs::create_dir_all(&dest).await?;
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "item".into());
    let dest_item = dest.join(&name);
    let meta = json!({
        "id": id,
        "original": target.strip_prefix(&home).unwrap_or(&target).to_string_lossy(),
        "name": name,
        "deleted_at": util::iso_now(),
        "is_dir": target.is_dir(),
    });
    tokio::fs::write(
        dest.join("meta.json"),
        serde_json::to_vec_pretty(&meta).unwrap(),
    )
    .await?;
    tokio::fs::rename(&target, &dest_item)
        .await
        .map_err(util::friendly_io)?;
    util::set_owner(&dest, uid, gid)?;
    if refresh_htaccess {
        crate::ops::sites::refresh_htaccess(state, &target).await?;
    }
    Ok(json!({ "deleted": true, "trashed": true, "trash_id": meta["id"], "path": rel }))
}

async fn remove_path(path: &Path) -> AgentResult<()> {
    let meta = std::fs::symlink_metadata(path).map_err(util::friendly_io)?;
    if meta.is_dir() && !meta.file_type().is_symlink() {
        tokio::fs::remove_dir_all(path)
            .await
            .map_err(util::friendly_io)
    } else {
        tokio::fs::remove_file(path)
            .await
            .map_err(util::friendly_io)
    }
}

pub async fn chmod(state: &AppState, params: Value) -> AgentResult<Value> {
    use std::os::unix::fs::PermissionsExt;
    let (_, home, _) = context(state, &params).await?;
    let rel = util::str_param(&params, "path")?;
    let target = util::resolve_existing(&home, &rel).await?;
    let mode_raw = util::str_param(&params, "mode")?;
    let mode = u32::from_str_radix(mode_raw.trim_start_matches("0o"), 8).map_err(|_| {
        AgentError::bad_request("invalid_mode", "Mode must be octal, for example 0644")
    })?;
    if mode > 0o7777 {
        return Err(AgentError::bad_request(
            "invalid_mode",
            "Mode is out of range",
        ));
    }
    if target == home && mode & 0o700 != 0o700 {
        return Err(AgentError::forbidden(
            "The home directory must remain accessible to its owner",
        ));
    }
    tokio::fs::set_permissions(&target, std::fs::Permissions::from_mode(mode))
        .await
        .map_err(util::friendly_io)?;
    Ok(entry_json(&home, &target))
}

pub async fn compress(state: &AppState, params: Value) -> AgentResult<Value> {
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let home = util::account_home(state, &username)?;
    let dest = util::str_param(&params, "destination")?;
    let format = params
        .get("format")
        .and_then(|v| v.as_str())
        .unwrap_or("tar.gz");
    let paths = params
        .get("paths")
        .and_then(|v| v.as_array())
        .ok_or_else(|| AgentError::bad_request("missing_paths", "paths is required"))?;
    let mut rels = Vec::new();
    for p in paths {
        let Some(s) = p.as_str() else { continue };
        let rel = util::validate_rel_path(s)?;
        if rel.is_empty() {
            return Err(AgentError::bad_request(
                "invalid_path",
                "Cannot archive the home directory itself",
            ));
        }
        let _ = util::resolve_existing(&home, &rel).await?;
        rels.push(rel);
    }
    if rels.is_empty() {
        return Err(AgentError::bad_request(
            "missing_paths",
            "Select at least one item",
        ));
    }
    let target = util::resolve_for_write(&home, &dest).await?;
    if target.exists() {
        return Err(AgentError::conflict("The archive already exists"));
    }
    let dest_rel = target
        .strip_prefix(&home)
        .unwrap_or(&target)
        .to_string_lossy()
        .to_string();
    let (uid, gid) = util::uid_gid(&username)?;
    // Archive members are passed as bare argv entries: a name starting with `-`
    // would be parsed as a tar/zip option (for example
    // `--checkpoint-action=exec=...`), which is root command execution.
    if rels.iter().any(|rel| rel.starts_with('-')) {
        return Err(AgentError::bad_request(
            "invalid_path",
            "Archive entries cannot start with '-'",
        ));
    }
    match format {
        "zip" => {
            let mut args = vec!["-r".to_string(), dest_rel.clone(), "--".to_string()];
            args.extend(rels.clone());
            let out = util::run("zip", args).await?;
            if !out.status.success() {
                return Err(AgentError::internal(format!(
                    "zip failed: {}",
                    util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 400)
                )));
            }
        }
        _ => {
            let mut args = vec![
                "-czf".to_string(),
                dest_rel.clone(),
                "-C".to_string(),
                home.to_string_lossy().to_string(),
                "--".to_string(),
            ];
            args.extend(rels.clone());
            let out = util::run("tar", args).await?;
            if !out.status.success() {
                return Err(AgentError::internal(format!(
                    "tar failed: {}",
                    util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 400)
                )));
            }
        }
    }
    util::set_owner(&target, uid, gid)?;
    Ok(
        json!({ "path": dest_rel, "format": format, "size": std::fs::metadata(&target).map(|m| m.len()).unwrap_or(0), "items": rels }),
    )
}

pub async fn extract(state: &AppState, params: Value) -> AgentResult<Value> {
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let home = util::account_home(state, &username)?;
    let archive = util::str_param(&params, "path")?;
    let archive_abs = util::resolve_existing(&home, &archive).await?;
    if !archive_abs.is_file() {
        return Err(AgentError::bad_request(
            "invalid_archive",
            "Archive path is not a file",
        ));
    }
    let dest_rel = params
        .get("destination")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let dest = util::resolve_for_write(&home, dest_rel).await?;
    tokio::fs::create_dir_all(&dest)
        .await
        .map_err(util::friendly_io)?;
    let dest_rel_abs = dest
        .strip_prefix(&home)
        .unwrap_or(&dest)
        .to_string_lossy()
        .to_string();
    let name = archive_abs
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_lowercase();
    let (uid, gid) = util::uid_gid(&username)?;
    if name.ends_with(".zip") {
        let out = util::run(
            "unzip",
            [
                "-o",
                archive_abs.to_string_lossy().as_ref(),
                "-d",
                dest.to_string_lossy().as_ref(),
            ],
        )
        .await?;
        if !out.status.success() {
            return Err(AgentError::internal(format!(
                "unzip failed: {}",
                util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 400)
            )));
        }
    } else if name.ends_with(".tar.gz") || name.ends_with(".tgz") || name.ends_with(".tar") {
        let out = util::run(
            "tar",
            [
                "-xf",
                archive_abs.to_string_lossy().as_ref(),
                "-C",
                dest.to_string_lossy().as_ref(),
                "--no-same-owner",
                "--no-same-permissions",
            ],
        )
        .await?;
        if !out.status.success() {
            return Err(AgentError::internal(format!(
                "tar failed: {}",
                util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 400)
            )));
        }
    } else {
        return Err(AgentError::bad_request(
            "unsupported_archive",
            "Only .zip, .tar, .tar.gz and .tgz archives can be extracted",
        ));
    }
    chown_tree(&dest, uid, gid);
    Ok(json!({ "extracted": true, "path": dest_rel_abs, "archive": archive }))
}

pub async fn upload(
    state: &AppState,
    username: &str,
    path: &str,
    data: Vec<u8>,
    overwrite: bool,
) -> AgentResult<Value> {
    if data.len() > MAX_UPLOAD_BYTES {
        return Err(AgentError::bad_request(
            "file_too_large",
            "Upload exceeds 512 MB",
        ));
    }
    let username = util::validate_username(username)?;
    let home = util::account_home(state, &username)?;
    let target = util::resolve_for_write(&home, path).await?;
    let (uid, gid) = util::uid_gid(&username)?;
    if target.is_dir() {
        return Err(AgentError::bad_request(
            "is_directory",
            "Target path is a directory",
        ));
    }
    if target.exists() && !overwrite {
        return Err(AgentError::conflict("A file with that name already exists"));
    }
    if crate::ops::sites::htaccess_validation_required(state)
        && crate::ops::sites::is_htaccess_path(&target)
    {
        let text = std::str::from_utf8(&data).map_err(|_| {
            AgentError::bad_request("invalid_htaccess", "The .htaccess file must be UTF-8 text")
        })?;
        crate::ops::htaccess_apply::validate_write(state, &username, &target, text)
            .map_err(|message| AgentError::bad_request("invalid_htaccess", message))?;
    }
    if let Some(parent) = target.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(util::friendly_io)?;
        // Folder uploads can create several levels at once. Keep the newly
        // created directories owned by the hosting user, not by the agent.
        let mut current = Some(parent);
        while let Some(dir) = current {
            if !dir.starts_with(&home) {
                break;
            }
            util::chown_best_effort(dir, uid, gid);
            if dir == home {
                break;
            }
            current = dir.parent();
        }
    }
    let tmp = target
        .parent()
        .unwrap_or(&home)
        .join(format!(".upload-{}", uuid::Uuid::new_v4()));
    tokio::fs::write(&tmp, &data)
        .await
        .map_err(util::friendly_io)?;
    tokio::fs::rename(&tmp, &target)
        .await
        .map_err(util::friendly_io)?;
    util::set_owner(&target, uid, gid)?;
    if crate::ops::sites::htaccess_validation_required(state)
        && crate::ops::sites::is_htaccess_path(&target)
    {
        crate::ops::sites::refresh_htaccess(state, &target).await?;
    }
    Ok(
        json!({ "uploaded": true, "path": path, "size": data.len(), "file": entry_json(&home, &target) }),
    )
}

pub async fn download(
    state: &AppState,
    username: &str,
    path: &str,
) -> AgentResult<(Vec<u8>, String)> {
    let username = util::validate_username(username)?;
    let home = util::account_home(state, &username)?;
    let target = util::resolve_existing(&home, path).await?;
    let meta = tokio::fs::metadata(&target)
        .await
        .map_err(util::friendly_io)?;
    if meta.is_dir() {
        return Err(AgentError::bad_request(
            "is_directory",
            "Directories cannot be downloaded",
        ));
    }
    if meta.len() > 1024 * 1024 * 1024 {
        return Err(AgentError::bad_request(
            "file_too_large",
            "Files larger than 1 GB cannot be downloaded through the panel",
        ));
    }
    let bytes = tokio::fs::read(&target).await.map_err(util::friendly_io)?;
    let mime = mime_for(
        target.file_name().and_then(|n| n.to_str()).unwrap_or(""),
        false,
    )
    .to_string();
    Ok((bytes, mime))
}

pub async fn trash_list(state: &AppState, params: Value) -> AgentResult<Value> {
    let (_, home, _) = context(state, &params).await?;
    let trash = home.join(".bpanel-trash");
    let mut items = Vec::new();
    if let Ok(mut rd) = tokio::fs::read_dir(&trash).await {
        while let Ok(Some(entry)) = rd.next_entry().await {
            let meta_path = entry.path().join("meta.json");
            if let Ok(raw) = tokio::fs::read(&meta_path).await {
                if let Ok(mut meta) = serde_json::from_slice::<Value>(&raw) {
                    let item = entry.path().join(meta["name"].as_str().unwrap_or("item"));
                    meta["size"] = json!(if item.is_dir() {
                        util::dir_size_sync(&item)
                    } else {
                        std::fs::metadata(&item).map(|m| m.len()).unwrap_or(0)
                    });
                    items.push(meta);
                }
            }
        }
    }
    items.sort_by(|a, b| {
        b["deleted_at"]
            .as_str()
            .unwrap_or("")
            .cmp(a["deleted_at"].as_str().unwrap_or(""))
    });
    Ok(json!({ "items": items }))
}

pub async fn trash_restore(state: &AppState, params: Value) -> AgentResult<Value> {
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let home = util::account_home(state, &username)?;
    let id = util::str_param(&params, "id")?;
    if !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(AgentError::bad_request("invalid_id", "Invalid trash id"));
    }
    let dir = home.join(".bpanel-trash").join(&id);
    let raw = tokio::fs::read(dir.join("meta.json"))
        .await
        .map_err(|_| AgentError::not_found("Trash item not found"))?;
    let meta: Value = serde_json::from_slice(&raw)
        .map_err(|_| AgentError::internal("Trash metadata is corrupt"))?;
    let original = meta["original"]
        .as_str()
        .ok_or_else(|| AgentError::internal("Trash metadata is incomplete"))?;
    let name = meta["name"].as_str().unwrap_or("item");
    if name.is_empty() || name.contains('/') || name == "." || name == ".." {
        return Err(AgentError::bad_request(
            "invalid_name",
            "Trash metadata contains an unsafe payload name",
        ));
    }
    let src = dir.join(name);
    if !src.exists() {
        return Err(AgentError::not_found("Trash payload is missing"));
    }
    let dst = util::resolve_for_write(&home, original).await?;
    if dst.exists() {
        return Err(AgentError::conflict("The original location is occupied"));
    }
    if let Some(parent) = dst.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    tokio::fs::rename(&src, &dst)
        .await
        .map_err(util::friendly_io)?;
    let _ = tokio::fs::remove_dir_all(&dir).await;
    Ok(json!({ "restored": true, "path": original }))
}

pub async fn trash_empty(state: &AppState, params: Value) -> AgentResult<Value> {
    let (_, home, _) = context(state, &params).await?;
    let trash = home.join(".bpanel-trash");
    let mut removed = 0usize;
    if let Ok(mut rd) = tokio::fs::read_dir(&trash).await {
        while let Ok(Some(entry)) = rd.next_entry().await {
            if tokio::fs::remove_dir_all(entry.path()).await.is_ok() {
                removed += 1;
            }
        }
    }
    Ok(json!({ "emptied": true, "removed": removed }))
}

pub async fn disk_usage(state: &AppState, params: Value) -> AgentResult<Value> {
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let home = util::account_home(state, &username)?;
    let rel = params.get("path").and_then(|v| v.as_str()).unwrap_or("");
    let target = util::resolve_existing(&home, rel).await?;
    let bytes = util::du_bytes(&target).await;
    let inodes = walkdir::WalkDir::new(&target)
        .follow_links(false)
        .into_iter()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file())
        .count() as u64;
    Ok(json!({ "path": rel, "bytes": bytes, "inodes": inodes }))
}

pub async fn search(state: &AppState, params: Value) -> AgentResult<Value> {
    let (_, home, _) = context(state, &params).await?;
    let query = util::str_param(&params, "q")?.to_ascii_lowercase();
    if query.len() < 2 {
        return Err(AgentError::bad_request(
            "invalid_query",
            "Search for at least two characters",
        ));
    }
    let base_rel = params.get("path").and_then(|v| v.as_str()).unwrap_or("");
    let base = util::resolve_existing(&home, base_rel).await?;
    let mut items = Vec::new();
    for entry in walkdir::WalkDir::new(&base)
        .follow_links(false)
        .max_depth(10)
        .into_iter()
        .filter_map(|e| e.ok())
    {
        if items.len() >= 200 {
            break;
        }
        if entry
            .file_name()
            .to_string_lossy()
            .to_ascii_lowercase()
            .contains(&query)
        {
            items.push(entry_json(&home, entry.path()));
        }
    }
    Ok(json!({ "items": items }))
}

pub async fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}
