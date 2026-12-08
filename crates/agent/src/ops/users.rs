use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::error::{AgentError, AgentResult};
use crate::util;
use crate::AppState;

fn user_exists(username: &str) -> bool {
    std::fs::read_to_string("/etc/passwd")
        .map(|raw| raw.lines().any(|l| l.split(':').next() == Some(username)))
        .unwrap_or(false)
}

fn group_exists(group: &str) -> bool {
    std::fs::read_to_string("/etc/group")
        .map(|raw| raw.lines().any(|l| l.split(':').next() == Some(group)))
        .unwrap_or(false)
}

fn group_gid(group: &str) -> Option<u32> {
    std::fs::read_to_string("/etc/group")
        .ok()?
        .lines()
        .find_map(|l| {
            let f: Vec<&str> = l.split(':').collect();
            if f.len() > 2 && f[0] == group {
                f[2].parse().ok()
            } else {
                None
            }
        })
}

const SFTP_SHELL: &str = "/usr/local/bin/bpanel-sftp";

async fn ensure_sftp_shell() -> AgentResult<()> {
    let server = [
        "/usr/lib/openssh/sftp-server",
        "/usr/libexec/openssh/sftp-server",
    ]
    .iter()
    .find(|path| Path::new(path).exists())
    .ok_or_else(|| AgentError::unsupported("OpenSSH sftp-server is not installed"))?;
    let script = format!("#!/bin/sh\nexec {server}\n");
    util::write_atomic(Path::new(SFTP_SHELL), script.as_bytes(), 0o755).await?;
    let shells = std::fs::read_to_string("/etc/shells").unwrap_or_default();
    if !shells.lines().any(|line| line.trim() == SFTP_SHELL) {
        let next = format!(
            "{}{SFTP_SHELL}\n",
            if shells.is_empty() || shells.ends_with('\n') {
                shells
            } else {
                format!("{shells}\n")
            }
        );
        util::write_atomic(Path::new("/etc/shells"), next.as_bytes(), 0o644).await?;
    }
    Ok(())
}

fn ensure_account_user(state: &AppState, username: &str) -> AgentResult<PathBuf> {
    let user = util::validate_username(username)?;
    let home = util::account_home(state, &user)?;
    if !home.starts_with(&state.config.home_root) {
        return Err(AgentError::forbidden("That user is not a hosting account"));
    }
    let (uid, _) = util::uid_gid(&user)?;
    if uid < 1000 {
        return Err(AgentError::forbidden("That user is a system account"));
    }
    Ok(home)
}

fn limits_from(params: &Value) -> Value {
    params.get("limits").cloned().unwrap_or_else(|| json!({}))
}

fn apply_limits(username: &str, uid: u32, limits: &Value) -> AgentResult<Value> {
    let cpu = limits
        .get("cpu_percent")
        .and_then(|v| v.as_u64())
        .unwrap_or(100)
        .clamp(10, 6400);
    let memory_mb = limits
        .get("memory_mb")
        .and_then(|v| v.as_u64())
        .unwrap_or(1024)
        .clamp(128, 1_048_576);
    let processes = limits
        .get("processes")
        .and_then(|v| v.as_u64())
        .unwrap_or(40)
        .clamp(5, 10_000);
    let io_mbps = limits
        .get("io_mbps")
        .and_then(|v| v.as_u64())
        .unwrap_or(0)
        .min(100_000);
    let slice = format!("user-{uid}.slice");
    let dir = PathBuf::from(format!("/etc/systemd/system/{slice}.d"));
    let mut conf = format!(
        "# Managed by BPanel — resource limits for {username}\n[Slice]\nCPUQuota={cpu}%\nMemoryMax={memory_mb}M\nTasksMax={processes}\nIOAccounting=true\n"
    );
    if io_mbps > 0 {
        conf.push_str(&format!("IOWeight=100\n# Bandwidth cap requested: {io_mbps} MB/s (enforced by the node traffic shaper)\n"));
    }
    std::fs::create_dir_all(&dir).map_err(util::friendly_io)?;
    std::fs::write(dir.join("50-bpanel.conf"), conf).map_err(util::friendly_io)?;
    let _ = std::process::Command::new("systemctl")
        .arg("daemon-reload")
        .output();
    let _ = std::process::Command::new("systemctl")
        .args([
            "set-property",
            "--runtime",
            &slice,
            &format!("CPUQuota={cpu}%"),
            &format!("MemoryMax={memory_mb}M"),
            &format!("TasksMax={processes}"),
        ])
        .output();
    Ok(
        json!({ "cpu_percent": cpu, "memory_mb": memory_mb, "processes": processes, "io_mbps": io_mbps, "slice": slice }),
    )
}

async fn mount_for(home: &Path) -> Option<String> {
    let out = util::run(
        "findmnt",
        ["-no", "TARGET", "--target", home.to_str().unwrap_or("/")],
    )
    .await
    .ok()?;
    if !out.status.success() {
        return None;
    }
    let target = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if target.is_empty() {
        None
    } else {
        Some(target)
    }
}

async fn apply_quota(home: &Path, username: &str, quota_mb: u64) -> (bool, String) {
    if quota_mb == 0 {
        return (true, "no limit requested".into());
    }
    if !util::command_exists("setquota") {
        return (false, "quota tools are not installed on this node".into());
    }
    let Some(mount) = mount_for(home).await else {
        return (
            false,
            "could not determine the filesystem for the account home".into(),
        );
    };
    let kb = (quota_mb * 1024).to_string();
    match util::run(
        "setquota",
        [
            "-u",
            username,
            kb.as_str(),
            kb.as_str(),
            "0",
            "0",
            mount.as_str(),
        ],
    )
    .await
    {
        Ok(out) if out.status.success() => (true, "quota applied".into()),
        Ok(out) => (
            false,
            util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 300),
        ),
        Err(e) => (false, e.message),
    }
}

pub async fn create(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    ensure_sftp_shell().await?;
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let password = util::str_param(&params, "password")?;
    if password.len() < 10 || password.len() > 200 || password.chars().any(|c| c.is_control()) {
        return Err(AgentError::bad_request(
            "invalid_password",
            "Account password must be 10-200 printable characters",
        ));
    }
    let home = params
        .get("home")
        .and_then(|v| v.as_str())
        .map(PathBuf::from)
        .unwrap_or_else(|| state.config.home_root.join(&username));
    if !home.is_absolute() || !home.starts_with(&state.config.home_root) {
        return Err(AgentError::bad_request(
            "invalid_home",
            "Home directory must be inside the configured home root",
        ));
    }
    let shell = util::validate_shell(
        params
            .get("shell")
            .and_then(|v| v.as_str())
            .unwrap_or(SFTP_SHELL),
    )?;

    if user_exists(&username) {
        let existing_home = util::account_home(state, &username)?;
        let (uid, gid) = util::uid_gid(&username)?;
        if uid < 1000 {
            return Err(AgentError::conflict(
                "That username belongs to a system account",
            ));
        }
        let pw = util::run_stdin(
            "chpasswd",
            Vec::<String>::new(),
            &format!("{username}:{password}\n"),
        )
        .await?;
        if !pw.status.success() {
            return Err(AgentError::internal("Could not reset the account password"));
        }
        let shell_update = util::run("usermod", ["-s", shell.as_str(), username.as_str()]).await?;
        if !shell_update.status.success() {
            return Err(AgentError::internal("Could not update the account shell"));
        }
        for sub in ["public_html", "logs", ".bpanel-trash", "tmp", "etc"] {
            util::ensure_dir_owned(
                &existing_home.join(sub),
                uid,
                if sub == "public_html" {
                    group_gid("www-data").unwrap_or(gid)
                } else {
                    gid
                },
                if sub == "public_html" { 0o750 } else { 0o700 },
            )
            .await?;
        }
        let web_gid = group_gid("www-data").unwrap_or(gid);
        util::set_owner(&existing_home, uid, web_gid)?;
        use std::os::unix::fs::PermissionsExt;
        // The web server must traverse the home directory to reach public_html.
        // Keep the home itself unlistable, while public_html stays 0750 and group-owned by www-data.
        let _ = std::fs::set_permissions(&existing_home, std::fs::Permissions::from_mode(0o751));
        let limits = apply_limits(&username, uid, &limits_from(&params))?;
        let quota_mb = params.get("quota_mb").and_then(|v| v.as_u64()).unwrap_or(0);
        let (quota_applied, quota_message) = apply_quota(&existing_home, &username, quota_mb).await;
        let _ = std::fs::remove_file(state.config.state_dir.join("suspended").join(&username));
        return Ok(json!({
            "username": username,
            "uid": uid,
            "gid": gid,
            "home": existing_home,
            "shell": shell,
            "limits": limits,
            "quota_applied": quota_applied,
            "quota_message": quota_message,
            "created": false,
        }));
    }

    let mut args: Vec<String> = vec![
        "-m".into(),
        "-d".into(),
        home.to_string_lossy().to_string(),
        "-s".into(),
        shell.clone(),
        "-U".into(),
    ];
    if group_exists("www-data") {
        args.push("-G".into());
        args.push("www-data".into());
    }
    args.push(username.clone());
    let out = util::run("useradd", args).await?;
    if !out.status.success() {
        return Err(AgentError::internal(format!(
            "useradd failed: {}",
            util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 500)
        )));
    }

    let pw = util::run_stdin(
        "chpasswd",
        Vec::<String>::new(),
        &format!("{username}:{password}\n"),
    )
    .await?;
    if !pw.status.success() {
        let _ = util::run("userdel", ["-r", username.as_str()]).await;
        return Err(AgentError::internal("Could not set the account password"));
    }

    let (uid, gid) = util::uid_gid(&username)?;
    let web_gid = group_gid("www-data").unwrap_or(gid);
    for sub in ["public_html", "logs", ".bpanel-trash", "tmp", "etc"] {
        util::ensure_dir_owned(
            &home.join(sub),
            uid,
            if sub == "public_html" { web_gid } else { gid },
            if sub == "public_html" { 0o750 } else { 0o700 },
        )
        .await?;
    }
    util::set_owner(&home, uid, web_gid)?;
    use std::os::unix::fs::PermissionsExt;
    // Allow traversal to public_html without allowing directory listings.
    let _ = std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o751));

    let limits = apply_limits(&username, uid, &limits_from(&params))?;
    let quota_mb = params.get("quota_mb").and_then(|v| v.as_u64()).unwrap_or(0);
    let (quota_applied, quota_message) = apply_quota(&home, &username, quota_mb).await;
    let suspended_dir = state.config.state_dir.join("suspended");
    let _ = std::fs::remove_file(suspended_dir.join(&username));

    Ok(json!({
        "username": username,
        "uid": uid,
        "gid": gid,
        "home": home,
        "shell": shell,
        "limits": limits,
        "quota_applied": quota_applied,
        "quota_message": quota_message,
    }))
}

async fn remove_php_pools(state: &AppState, username: &str) {
    let Ok(mut versions) = tokio::fs::read_dir(&state.config.php_fpm_dir).await else {
        return;
    };
    while let Ok(Some(entry)) = versions.next_entry().await {
        let version = entry.file_name().to_string_lossy().to_string();
        let pool = entry
            .path()
            .join("fpm/pool.d")
            .join(format!("bpanel-{username}.conf"));
        if tokio::fs::remove_file(&pool).await.is_ok() {
            let _ = util::run(
                "systemctl",
                ["reload-or-restart", format!("php{version}-fpm").as_str()],
            )
            .await;
        }
    }
}

pub async fn delete(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let username = util::str_param(&params, "username")?;
    let home = ensure_account_user(state, &username)?;
    let remove_home = params
        .get("remove_home")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let mut args = vec!["-f"];
    if remove_home {
        args.push("-r");
    }
    args.push(username.as_str());
    let out = util::run("userdel", args).await?;
    if !out.status.success() {
        return Err(AgentError::internal(format!(
            "userdel failed: {}",
            util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 500)
        )));
    }
    // userdel leaves a spooled crontab behind; remove the panel-managed one so
    // a recreated account can never inherit an old job.
    let cron_path = PathBuf::from("/var/spool/cron/crontabs").join(&username);
    let _ = tokio::fs::remove_file(&cron_path).await;
    let _ = util::run("systemctl", ["reload", "cron"]).await;
    let _ = util::run("systemctl", ["stop", &format!("bpanel-app-{username}*")]).await;
    remove_php_pools(state, &username).await;
    let _ = std::fs::remove_file(state.config.state_dir.join("suspended").join(&username));
    if !remove_home && home.exists() {
        return Ok(json!({ "deleted": true, "username": username, "home_kept": home }));
    }
    Ok(json!({ "deleted": true, "username": username }))
}

pub async fn suspend(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let username = util::str_param(&params, "username")?;
    ensure_account_user(state, &username)?;
    let reason = params
        .get("reason")
        .and_then(|v| v.as_str())
        .unwrap_or("Suspended by administrator");
    util::run_ok("usermod", ["-L", username.as_str()]).await?;
    let _ = util::run("usermod", ["-e", "1", username.as_str()]).await;
    let _ = util::run("usermod", ["-s", "/usr/sbin/nologin", username.as_str()]).await;
    let dir = state.config.state_dir.join("suspended");
    std::fs::create_dir_all(&dir).map_err(util::friendly_io)?;
    std::fs::write(dir.join(&username), reason).map_err(util::friendly_io)?;
    let _ = util::run("pkill", ["-TERM", "-u", username.as_str()]).await;
    Ok(json!({ "suspended": true, "username": username, "reason": reason }))
}

pub async fn unsuspend(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let username = util::str_param(&params, "username")?;
    ensure_account_user(state, &username)?;
    let _ = util::run("usermod", ["-U", username.as_str()]).await;
    let _ = util::run("usermod", ["-e", "", username.as_str()]).await;
    let shell = params
        .get("shell")
        .and_then(|v| v.as_str())
        .unwrap_or(SFTP_SHELL);
    util::validate_shell(shell)?;
    let _ = util::run("usermod", ["-s", shell, username.as_str()]).await;
    let _ = std::fs::remove_file(state.config.state_dir.join("suspended").join(&username));
    Ok(json!({ "suspended": false, "username": username }))
}

pub async fn password(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let username = util::str_param(&params, "username")?;
    ensure_account_user(state, &username)?;
    let password = util::str_param(&params, "password")?;
    if password.len() < 10 || password.len() > 200 || password.chars().any(|c| c.is_control()) {
        return Err(AgentError::bad_request(
            "invalid_password",
            "Password must be 10-200 printable characters",
        ));
    }
    let out = util::run_stdin(
        "chpasswd",
        Vec::<String>::new(),
        &format!("{username}:{password}\n"),
    )
    .await?;
    if !out.status.success() {
        return Err(AgentError::internal(format!(
            "chpasswd failed: {}",
            util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 400)
        )));
    }
    Ok(json!({ "updated": true, "username": username }))
}

pub async fn list(state: &AppState, params: Value) -> AgentResult<Value> {
    let query = params
        .get("q")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mut items = Vec::new();
    let passwd = std::fs::read_to_string("/etc/passwd").unwrap_or_default();
    let anchored = state.config.home_root.to_string_lossy().to_string();
    for line in passwd.lines() {
        let f: Vec<&str> = line.split(':').collect();
        if f.len() < 7 {
            continue;
        }
        let uid: u32 = match f[2].parse() {
            Ok(v) => v,
            Err(_) => continue,
        };
        if uid < 1000 || !f[5].starts_with(&anchored) {
            continue;
        }
        if !query.is_empty() && !f[0].to_lowercase().contains(&query) {
            continue;
        }
        let locked = std::process::Command::new("passwd")
            .args(["-S", f[0]])
            .output()
            .map(|o| {
                String::from_utf8_lossy(&o.stdout)
                    .split_whitespace()
                    .nth(1)
                    .map(|s| s == "L")
                    .unwrap_or(false)
            })
            .unwrap_or(false);
        items.push(json!({
            "username": f[0],
            "uid": uid,
            "gid": f[3].parse::<u32>().unwrap_or(0),
            "home": f[5],
            "shell": f[6],
            "gecos": f[4],
            "locked": locked,
            "suspended": state.config.state_dir.join("suspended").join(f[0]).exists(),
        }));
    }
    items.sort_by(|a, b| {
        a["username"]
            .as_str()
            .unwrap_or("")
            .cmp(b["username"].as_str().unwrap_or(""))
    });
    Ok(json!({ "items": items, "total": items.len() }))
}

pub async fn stats(state: &AppState, params: Value) -> AgentResult<Value> {
    let username = util::str_param(&params, "username")?;
    let home = ensure_account_user(state, &username)?;
    let bytes = util::du_bytes(&home).await;
    let inodes = walkdir::WalkDir::new(&home)
        .follow_links(false)
        .into_iter()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file())
        .count() as u64;
    let processes = util::run("pgrep", ["-u", username.as_str()])
        .await
        .map(|o| String::from_utf8_lossy(&o.stdout).lines().count())
        .unwrap_or(0);
    let last = util::run("lastlog", ["-u", username.as_str()])
        .await
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .unwrap_or_default();
    let quota = quota_for(&username, &home).await;
    Ok(json!({
        "username": username,
        "home": home,
        "disk_bytes": bytes,
        "inodes": inodes,
        "processes": processes,
        "lastlog": util::truncate(last.trim(), 500),
        "quota": quota,
        "suspended": state.config.state_dir.join("suspended").join(&username).exists(),
    }))
}

async fn quota_for(username: &str, home: &Path) -> Value {
    if !util::command_exists("quota") {
        return Value::Null;
    }
    let out = match util::run("quota", ["-u", username]).await {
        Ok(o) => o,
        Err(_) => return Value::Null,
    };
    if !out.status.success() {
        return Value::Null;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let line = text.lines().find(|l| l.contains(username));
    match line {
        Some(l) => json!({ "raw": l.trim(), "mount": home }),
        None => Value::Null,
    }
}

pub async fn limits_set(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let username = util::str_param(&params, "username")?;
    ensure_account_user(state, &username)?;
    let (uid, _) = util::uid_gid(&username)?;
    let limits = apply_limits(&username, uid, &limits_from(&params))?;
    Ok(json!({ "username": username, "limits": limits }))
}

pub async fn quota_set(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let username = util::str_param(&params, "username")?;
    let home = ensure_account_user(state, &username)?;
    let quota_mb = params.get("quota_mb").and_then(|v| v.as_u64()).unwrap_or(0);
    let (applied, message) = apply_quota(&home, &username, quota_mb).await;
    Ok(
        json!({ "username": username, "quota_mb": quota_mb, "applied": applied, "message": message }),
    )
}

pub async fn ssh_keys(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let username = util::str_param(&params, "username")?;
    let home = ensure_account_user(state, &username)?;
    let keys = params
        .get("keys")
        .and_then(|v| v.as_array())
        .ok_or_else(|| AgentError::bad_request("missing_keys", "keys is required"))?;
    if keys.len() > 30 {
        return Err(AgentError::bad_request(
            "too_many_keys",
            "At most 30 keys are allowed",
        ));
    }
    let mut out = String::new();
    for key in keys {
        let Some(k) = key.as_str() else { continue };
        let trimmed = k.trim();
        if trimmed.len() > 4096
            || trimmed.contains('\n')
            || !(trimmed.starts_with("ssh-")
                || trimmed.starts_with("ecdsa-")
                || trimmed.starts_with("sk-"))
        {
            return Err(AgentError::bad_request(
                "invalid_key",
                "One or more SSH keys are invalid",
            ));
        }
        out.push_str(trimmed);
        out.push('\n');
    }
    let (uid, gid) = util::uid_gid(&username)?;
    let dir = home.join(".ssh");
    util::ensure_dir_owned(&dir, uid, gid, 0o700).await?;
    let path = dir.join("authorized_keys");
    util::write_atomic(&path, out.as_bytes(), 0o600).await?;
    util::set_owner(&path, uid, gid)?;
    Ok(json!({ "updated": true, "count": keys.len() }))
}
