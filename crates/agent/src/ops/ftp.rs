use std::path::Path;

use serde_json::{json, Value};

use crate::error::{AgentError, AgentResult};
use crate::util;
use crate::AppState;

const VSFTPD_CONF: &str = "/etc/vsftpd.conf";

fn require_vsftpd() -> AgentResult<()> {
    if !util::command_exists("vsftpd") {
        return Err(AgentError::unsupported(
            "vsftpd is not installed on this node",
        ));
    }
    Ok(())
}

async fn ensure_config() -> AgentResult<()> {
    let raw = tokio::fs::read_to_string(VSFTPD_CONF)
        .await
        .unwrap_or_default();
    let managed_keys = [
        "listen",
        "listen_ipv6",
        "local_enable",
        "write_enable",
        "local_umask",
        "chroot_local_user",
        "allow_writeable_chroot",
        "check_shell",
        "pam_service_name",
        "userlist_enable",
        "pasv_enable",
        "pasv_min_port",
        "pasv_max_port",
        "ssl_enable",
        "anonymous_enable",
        "local_root",
    ];
    let mut kept: Vec<&str> = raw
        .lines()
        .filter(|line| {
            let trimmed = line.trim();
            if trimmed.starts_with('#') || trimmed.is_empty() {
                return true;
            }
            let key = trimmed.split('=').next().unwrap_or("");
            !managed_keys.contains(&key)
        })
        .collect();
    kept.push("# BPanel managed settings");
    kept.extend([
        "listen=YES",
        "listen_ipv6=NO",
        "anonymous_enable=NO",
        "local_enable=YES",
        "write_enable=YES",
        "local_umask=022",
        "chroot_local_user=YES",
        "allow_writeable_chroot=YES",
        "check_shell=NO",
        "pam_service_name=vsftpd",
        "userlist_enable=NO",
        "pasv_enable=YES",
        "pasv_min_port=40000",
        "pasv_max_port=40100",
        "ssl_enable=NO",
    ]);
    util::write_atomic(
        Path::new(VSFTPD_CONF),
        (kept.join("\n") + "\n").as_bytes(),
        0o644,
    )
    .await?;
    let shells_path = Path::new("/etc/shells");
    let shells_raw = tokio::fs::read_to_string(shells_path)
        .await
        .unwrap_or_default();
    if !shells_raw.lines().any(|l| l.trim() == "/usr/sbin/nologin") {
        let next = format!(
            "{}{}/usr/sbin/nologin\n",
            shells_raw,
            if shells_raw.is_empty() || shells_raw.ends_with('\n') {
                ""
            } else {
                "\n"
            }
        );
        util::write_atomic(shells_path, next.as_bytes(), 0o644).await?;
    }
    let out = util::run("systemctl", ["restart", "vsftpd"]).await?;
    if !out.status.success() {
        return Err(AgentError::internal(format!(
            "vsftpd could not start: {}",
            util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 500)
        )));
    }
    Ok(())
}

pub async fn create(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    require_vsftpd()?;
    let username = util::validate_ftp_username(&util::str_param(&params, "username")?)?;
    let password = util::str_param(&params, "password")?;
    if password.len() < 10 || password.len() > 200 || password.chars().any(|c| c.is_control()) {
        return Err(AgentError::bad_request(
            "invalid_password",
            "FTP password must be 10-200 printable characters",
        ));
    }
    let home_raw = util::str_param(&params, "home")?;
    let home = Path::new(&home_raw);
    if !home.is_absolute() || !home.starts_with(&state.config.home_root) {
        return Err(AgentError::bad_request(
            "invalid_home",
            "FTP home must be inside the hosting home root",
        ));
    }
    tokio::fs::create_dir_all(home)
        .await
        .map_err(util::friendly_io)?;
    let owner = params
        .get("owner")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let owner_ids = match owner.as_deref() {
        Some(o) => {
            let ids = util::uid_gid(o)?;
            // uid/gid 0 (or any system account) would give the FTP login root
            // or service-level access over the whole filesystem.
            if ids.0 < 1000 || ids.1 < 1000 {
                return Err(AgentError::bad_request(
                    "invalid_owner",
                    "FTP owner must be a hosting account, not a system user",
                ));
            }
            let owner_home = util::account_home(state, o)?;
            if !home.starts_with(&owner_home) {
                return Err(AgentError::bad_request(
                    "invalid_home",
                    "FTP home must stay inside the owner's home directory",
                ));
            }
            Some(ids)
        }
        None => {
            let expected = state.config.home_root.join(&username);
            if home != expected {
                return Err(AgentError::bad_request(
                    "invalid_home",
                    "FTP home must be the login's own home directory",
                ));
            }
            None
        }
    };
    let exists = std::fs::read_to_string("/etc/passwd")
        .map(|p| {
            p.lines()
                .any(|l| l.split(':').next() == Some(username.as_str()))
        })
        .unwrap_or(false);
    if exists {
        let out = util::run_stdin(
            "chpasswd",
            Vec::<String>::new(),
            &format!("{username}:{password}\n"),
        )
        .await?;
        if !out.status.success() {
            return Err(AgentError::internal("Could not update the FTP password"));
        }
        let _ = util::run("usermod", ["-s", "/usr/sbin/nologin", username.as_str()]).await;
        if let Some((uid, gid)) = owner_ids {
            let _ = util::run(
                "usermod",
                [
                    "-o",
                    "-u",
                    &uid.to_string(),
                    "-g",
                    &gid.to_string(),
                    username.as_str(),
                ],
            )
            .await;
        }
    } else {
        let mut args: Vec<String> = vec![
            "-M".into(),
            "-d".into(),
            home_raw.clone(),
            "-s".into(),
            "/usr/sbin/nologin".into(),
        ];
        match owner_ids {
            Some((uid, gid)) => {
                args.extend([
                    "-o".into(),
                    "-u".into(),
                    uid.to_string(),
                    "-g".into(),
                    gid.to_string(),
                ]);
            }
            None => args.extend(["-U".into()]),
        }
        args.push(username.clone());
        let out = util::run("useradd", args).await?;
        if !out.status.success() {
            return Err(AgentError::internal(format!(
                "useradd failed: {}",
                util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 400)
            )));
        }
        let out = util::run_stdin(
            "chpasswd",
            Vec::<String>::new(),
            &format!("{username}:{password}\n"),
        )
        .await?;
        if !out.status.success() {
            let _ = util::run("userdel", [username.as_str()]).await;
            return Err(AgentError::internal("Could not set the FTP password"));
        }
    }
    let _ = util::run("usermod", ["-d", home_raw.as_str(), username.as_str()]).await;
    if owner_ids.is_none() {
        let (uid, gid) = util::uid_gid(&username)?;
        let _ = util::run("chown", ["-R", &format!("{uid}:{gid}"), home_raw.as_str()]).await;
    }
    ensure_config().await?;
    Ok(json!({ "created": true, "username": username, "home": home_raw, "protocol": "ftp" }))
}

pub async fn delete(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let username = util::validate_ftp_username(&util::str_param(&params, "username")?)?;
    let keep_user = params
        .get("keep_user")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if !keep_user {
        let home = util::account_home(state, &username).ok();
        if let Some(h) = home {
            if h.starts_with(&state.config.home_root)
                && h.file_name().and_then(|n| n.to_str()) == Some(username.as_str())
            {
                return Err(AgentError::forbidden(
                    "Refusing to delete the primary hosting account through FTP management",
                ));
            }
        }
        let out = util::run("userdel", [username.as_str()]).await?;
        if !out.status.success() {
            return Err(AgentError::internal("Could not delete the FTP user"));
        }
    } else {
        let _ = util::run("usermod", ["-L", username.as_str()]).await;
    }
    Ok(json!({ "deleted": true, "username": username }))
}

pub async fn status() -> AgentResult<Value> {
    Ok(json!({
        "installed": util::command_exists("vsftpd"),
        "status": crate::ops::system::service_status("vsftpd"),
        "port": 21,
    }))
}
