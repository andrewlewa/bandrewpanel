use std::net::IpAddr;
use std::path::Path;

use serde_json::{json, Value};

use crate::error::{AgentError, AgentResult};
use crate::util;
use crate::AppState;

fn validate_remote(value: &str) -> AgentResult<String> {
    let remote = value.trim();
    if remote.is_empty()
        || remote.len() > 500
        || remote.chars().any(|c| {
            c.is_control() || c == ';' || c == '&' || c == '|' || c == '$' || c == '`' || c == '\''
        })
    {
        return Err(AgentError::bad_request(
            "invalid_remote",
            "Git remote URL is invalid",
        ));
    }
    let ok = remote.starts_with("https://")
        || remote.starts_with("http://")
        || remote.starts_with("ssh://")
        || (remote.starts_with("git@") && remote.contains(':'));
    if !ok {
        return Err(AgentError::bad_request(
            "invalid_remote",
            "Use an https://, ssh:// or git@host:path remote",
        ));
    }
    Ok(remote.to_string())
}

fn remote_host(remote: &str) -> Option<String> {
    let authority = if let Some(rest) = remote.strip_prefix("git@") {
        rest.split(':').next()?
    } else {
        remote.split("://").nth(1)?.split('/').next()?
    };
    let authority = authority.rsplit('@').next().unwrap_or(authority);
    if let Some(rest) = authority.strip_prefix('[') {
        return rest.split(']').next().map(|value| value.to_string());
    }
    authority
        .split(':')
        .next()
        .filter(|value| !value.is_empty())
        .map(|value| value.to_string())
}

fn private_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            ip.is_private()
                || ip.is_loopback()
                || ip.is_link_local()
                || ip.is_unspecified()
                || ip.is_multicast()
                || ip.is_broadcast()
        }
        IpAddr::V6(ip) => {
            ip.is_loopback()
                || ip.is_unspecified()
                || ip.is_multicast()
                || (ip.segments()[0] & 0xfe00) == 0xfc00
                || (ip.segments()[0] & 0xffc0) == 0xfe80
        }
    }
}

async fn ensure_public_remote(remote: &str) -> AgentResult<()> {
    let host = remote_host(remote).ok_or_else(|| {
        AgentError::bad_request("invalid_remote", "Git remote host could not be determined")
    })?;
    let lower = host.to_ascii_lowercase();
    if lower == "localhost"
        || lower.ends_with(".localhost")
        || lower.ends_with(".local")
        || lower.ends_with(".internal")
        || lower.ends_with(".home.arpa")
        || lower == "metadata.google.internal"
    {
        return Err(AgentError::bad_request(
            "private_remote",
            "Git remote must resolve to a public host",
        ));
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        if private_ip(ip) {
            return Err(AgentError::bad_request(
                "private_remote",
                "Git remote must resolve to a public host",
            ));
        }
        return Ok(());
    }
    let addresses = tokio::net::lookup_host((host.as_str(), 443u16))
        .await
        .map_err(|_| {
            AgentError::bad_request("invalid_remote", "Git remote host could not be resolved")
        })?;
    let mut any = false;
    for address in addresses {
        any = true;
        if private_ip(address.ip()) {
            return Err(AgentError::bad_request(
                "private_remote",
                "Git remote must resolve to a public host",
            ));
        }
    }
    if !any {
        return Err(AgentError::bad_request(
            "invalid_remote",
            "Git remote host could not be resolved",
        ));
    }
    Ok(())
}

fn validate_branch(value: &str) -> AgentResult<String> {
    let branch = value.trim();
    if branch.is_empty()
        || branch.len() > 120
        || !branch
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._/-".contains(c))
        || branch.contains("..")
    {
        return Err(AgentError::bad_request(
            "invalid_branch",
            "Branch name is invalid",
        ));
    }
    Ok(branch.to_string())
}

fn repo_path(state: &AppState, username: &str, raw: &str) -> AgentResult<String> {
    let home = state.config.home_root.join(username);
    let path = util::normalize_docroot(state, username, raw)?;
    if !Path::new(&path).starts_with(&home) || path == home.to_string_lossy() {
        return Err(AgentError::bad_request(
            "invalid_path",
            "Repository path must be inside the account home",
        ));
    }
    Ok(path)
}

async fn git_as(username: &str, home: &str, args: &[String]) -> AgentResult<String> {
    let mut cmd: Vec<String> = vec![
        "-u".into(),
        username.into(),
        "--".into(),
        "env".into(),
        format!("HOME={home}"),
        "git".into(),
    ];
    cmd.extend(args.iter().cloned());
    let out = util::run("runuser", cmd).await?;
    if !out.status.success() {
        return Err(AgentError::bad_request(
            "git_error",
            util::truncate(
                format!(
                    "{}{}",
                    String::from_utf8_lossy(&out.stdout),
                    String::from_utf8_lossy(&out.stderr)
                )
                .trim(),
                1000,
            ),
        ));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

pub async fn clone(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    if !util::command_exists("git") {
        return Err(AgentError::unsupported("Git is not installed on this node"));
    }
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let remote = validate_remote(&util::str_param(&params, "remote")?)?;
    ensure_public_remote(&remote).await?;
    let branch = validate_branch(
        params
            .get("branch")
            .and_then(|v| v.as_str())
            .unwrap_or("main"),
    )?;
    let path = repo_path(state, &username, &util::str_param(&params, "path")?)?;
    if Path::new(&path).exists() {
        let entries = std::fs::read_dir(&path).map(|d| d.count()).unwrap_or(1);
        if entries > 0 {
            return Err(AgentError::conflict("The repository path is not empty"));
        }
    }
    tokio::fs::create_dir_all(Path::new(&path).parent().unwrap_or(Path::new("/tmp")))
        .await
        .map_err(util::friendly_io)?;
    let home = state
        .config
        .home_root
        .join(&username)
        .to_string_lossy()
        .to_string();
    let (uid, gid) = util::uid_gid(&username)?;
    util::set_owner(
        Path::new(&path).parent().unwrap_or(Path::new("/tmp")),
        uid,
        gid,
    )
    .ok();
    let out = git_as(
        &username,
        &home,
        &[
            arg("clone"),
            arg("--branch"),
            branch.clone(),
            remote.clone(),
            path.clone(),
        ],
    )
    .await?;
    let commit = git_as(
        &username,
        &home,
        &[arg("-C"), arg(&path), arg("rev-parse"), arg("HEAD")],
    )
    .await
    .unwrap_or_default();
    Ok(
        json!({ "cloned": true, "path": path, "branch": branch, "commit": commit, "output": util::truncate(&out, 800) }),
    )
}

pub async fn sync(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let path = repo_path(state, &username, &util::str_param(&params, "path")?)?;
    if !Path::new(&path).join(".git").exists() {
        return Err(AgentError::not_found("Git repository not found"));
    }
    let branch = params
        .get("branch")
        .and_then(|v| v.as_str())
        .map(validate_branch)
        .transpose()?;
    let home = state
        .config
        .home_root
        .join(&username)
        .to_string_lossy()
        .to_string();
    if let Some(branch) = &branch {
        git_as(
            &username,
            &home,
            &[
                arg("-C"),
                arg(&path),
                arg("fetch"),
                arg("--all"),
                arg("--prune"),
            ],
        )
        .await?;
        git_as(
            &username,
            &home,
            &[arg("-C"), arg(&path), arg("checkout"), arg(branch)],
        )
        .await?;
        git_as(
            &username,
            &home,
            &[arg("-C"), arg(&path), arg("pull"), arg("--ff-only")],
        )
        .await?;
    } else {
        git_as(
            &username,
            &home,
            &[arg("-C"), arg(&path), arg("pull"), arg("--ff-only")],
        )
        .await?;
    }
    let status = git_as(
        &username,
        &home,
        &[
            arg("-C"),
            arg(&path),
            arg("status"),
            arg("--porcelain=v1"),
            arg("-b"),
        ],
    )
    .await?;
    let commit = git_as(
        &username,
        &home,
        &[
            arg("-C"),
            arg(&path),
            arg("log"),
            arg("-1"),
            arg("--format=%H%x09%an%x09%ar%x09%s"),
        ],
    )
    .await?;
    Ok(json!({ "synced": true, "branch": branch, "status": status, "commit": commit }))
}

pub async fn status(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let path = repo_path(state, &username, &util::str_param(&params, "path")?)?;
    if !Path::new(&path).join(".git").exists() {
        return Err(AgentError::not_found("Git repository not found"));
    }
    let home = state
        .config
        .home_root
        .join(&username)
        .to_string_lossy()
        .to_string();
    let status = git_as(
        &username,
        &home,
        &[
            arg("-C"),
            arg(&path),
            arg("status"),
            arg("--porcelain=v1"),
            arg("-b"),
        ],
    )
    .await?;
    let commit = git_as(
        &username,
        &home,
        &[
            arg("-C"),
            arg(&path),
            arg("log"),
            arg("-1"),
            arg("--format=%H%x09%an%x09%ar%x09%s"),
        ],
    )
    .await?;
    Ok(json!({ "status": status, "commit": commit }))
}

pub async fn delete(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let path = repo_path(state, &username, &util::str_param(&params, "path")?)?;
    if !Path::new(&path).join(".git").exists() {
        return Err(AgentError::not_found("Git repository not found"));
    }
    let keep_files = params
        .get("keep_files")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    if keep_files {
        let _ = tokio::fs::remove_dir_all(Path::new(&path).join(".git")).await;
    } else {
        tokio::fs::remove_dir_all(&path)
            .await
            .map_err(util::friendly_io)?;
    }
    Ok(json!({ "deleted": true, "path": path }))
}

fn arg(value: impl Into<String>) -> String {
    value.into()
}

pub async fn exec(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let command = util::str_param(&params, "command")?;
    if command.trim().is_empty() || command.len() > 4000 || command.contains('\0') {
        return Err(AgentError::bad_request(
            "invalid_command",
            "Command is empty or too long",
        ));
    }
    let home = state.config.home_root.join(&username);
    let home_real = tokio::fs::canonicalize(&home)
        .await
        .map_err(|_| AgentError::not_found("Account home directory does not exist"))?;
    let cwd = match params.get("cwd").and_then(|v| v.as_str()) {
        Some(raw) if !raw.trim().is_empty() => {
            let path = util::normalize_docroot(state, &username, raw)?;
            if !Path::new(&path).starts_with(&home) {
                return Err(AgentError::bad_request(
                    "invalid_cwd",
                    "Working directory must be inside the account home",
                ));
            }
            path
        }
        _ => home.to_string_lossy().to_string(),
    };
    if !Path::new(&cwd).exists() {
        return Err(AgentError::bad_request(
            "invalid_cwd",
            "Working directory does not exist",
        ));
    }
    // Resolve symlinks before handing the path to the shell. A lexical prefix
    // check alone lets a symlink inside the home point outside it.
    let cwd_real = tokio::fs::canonicalize(&cwd).await.map_err(|_| {
        AgentError::bad_request("invalid_cwd", "Working directory cannot be resolved")
    })?;
    if !cwd_real.starts_with(&home_real) {
        return Err(AgentError::bad_request(
            "invalid_cwd",
            "Working directory must resolve inside the account home",
        ));
    }
    let cwd = cwd_real.to_string_lossy().to_string();
    let workdir = cwd.replace('\'', "'\\''");
    let wrapped = format!("cd '{workdir}' && {command}");
    let out = util::run(
        "runuser",
        [
            "-u",
            username.as_str(),
            "--",
            "timeout",
            "30",
            "bash",
            "-lc",
            wrapped.as_str(),
        ],
    )
    .await?;
    Ok(json!({
        "exit_code": out.status.code().unwrap_or(-1),
        "stdout": util::truncate(String::from_utf8_lossy(&out.stdout).trim_end(), 200_000),
        "stderr": util::truncate(String::from_utf8_lossy(&out.stderr).trim_end(), 20_000),
        "cwd": cwd,
        "username": username,
    }))
}
