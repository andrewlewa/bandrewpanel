use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::error::{AgentError, AgentResult};
use crate::util;
use crate::AppState;

const UNIT_DIR: &str = "/etc/systemd/system";

fn unit_name(username: &str, name: &str) -> String {
    format!("bpanel-app-{username}-{name}")
}

fn validate_name(name: &str) -> AgentResult<String> {
    let n = name.trim().to_lowercase();
    if n.len() < 2
        || n.len() > 40
        || !n
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    {
        return Err(AgentError::bad_request(
            "invalid_name",
            "Application name must be 2-40 lowercase letters, digits or hyphens",
        ));
    }
    Ok(n)
}

fn validate_kind(kind: &str) -> AgentResult<&'static str> {
    match kind {
        "node" => Ok("node"),
        "python" => Ok("python3"),
        "ruby" => Ok("ruby"),
        _ => Err(AgentError::bad_request(
            "invalid_kind",
            "Application type must be node, python or ruby",
        )),
    }
}

fn exec_binary(kind: &str) -> AgentResult<&'static str> {
    match kind {
        "node" => Ok("/usr/bin/node"),
        "python" => Ok("/usr/bin/python3"),
        "ruby" => Ok("/usr/bin/ruby"),
        _ => Err(AgentError::bad_request(
            "invalid_kind",
            "Unsupported application type",
        )),
    }
}

pub async fn create(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let name = validate_name(&util::str_param(&params, "name")?)?;
    let kind = util::str_param(&params, "kind")?;
    validate_kind(&kind)?;
    let home = util::account_home(state, &username)?;
    let app_root_raw = util::str_param(&params, "app_root")?;
    // The value is interpolated into a systemd unit, so a newline would inject
    // ExecStart=/ExecStartPre= lines and run as root.
    if app_root_raw.contains(['\n', '\r', '\0']) {
        return Err(AgentError::bad_request(
            "invalid_root",
            "Application root contains invalid characters",
        ));
    }
    let app_root = PathBuf::from(&app_root_raw);
    if !app_root.is_absolute() || !app_root.starts_with(&home) {
        return Err(AgentError::bad_request(
            "invalid_root",
            "Application root must be inside the account home",
        ));
    }
    let home_real = std::fs::canonicalize(&home)
        .map_err(|_| AgentError::bad_request("invalid_root", "Account home cannot be resolved"))?;
    let parent = app_root.parent().unwrap_or(&home);
    let resolved = std::fs::canonicalize(parent).unwrap_or_else(|_| parent.to_path_buf());
    if !resolved.starts_with(&home_real) {
        return Err(AgentError::bad_request(
            "invalid_root",
            "Application root must resolve inside the account home",
        ));
    }
    let startup_file = params
        .get("startup_file")
        .and_then(|v| v.as_str())
        .unwrap_or("app.js");
    let startup = util::validate_rel_path(startup_file)?;
    let startup_abs = app_root.join(&startup);
    if !startup_abs.exists() {
        return Err(AgentError::not_found(format!(
            "Startup file {startup} does not exist"
        )));
    }
    let port = params.get("port").and_then(|v| v.as_u64()).unwrap_or(3000);
    if !(1024..=65535).contains(&port) {
        return Err(AgentError::bad_request(
            "invalid_port",
            "Port must be between 1024 and 65535",
        ));
    }
    let (uid, gid) = util::uid_gid(&username)?;
    tokio::fs::create_dir_all(&app_root)
        .await
        .map_err(util::friendly_io)?;
    util::set_owner(&app_root, uid, gid)?;
    let etc = home.join("etc");
    util::ensure_dir_owned(&etc, uid, gid, 0o700).await?;
    let env_path = etc.join(format!("bpanel-app-{name}.env"));
    let mut env_body = format!("PORT={port}\nNODE_ENV=production\n");
    if let Some(env) = params.get("env").and_then(|v| v.as_object()) {
        for (key, value) in env.iter().take(50) {
            if !key
                .chars()
                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
                || key.len() > 64
            {
                return Err(AgentError::bad_request(
                    "invalid_env",
                    "Environment variable names must be UPPER_SNAKE_CASE",
                ));
            }
            let val = value.as_str().unwrap_or("");
            if val.contains('\n') || val.contains('\r') || val.len() > 2000 {
                return Err(AgentError::bad_request(
                    "invalid_env",
                    "Environment variable values cannot contain newlines",
                ));
            }
            env_body.push_str(&format!("{key}={val}\n"));
        }
    }
    util::write_atomic(&env_path, env_body.as_bytes(), 0o600).await?;
    util::set_owner(&env_path, uid, gid)?;

    let unit = unit_name(&username, &name);
    let exec = exec_binary(&kind)?;
    let conf = format!(
        r#"[Unit]
Description=BPanel application {name} for {username}
After=network.target

[Service]
Type=simple
User={username}
Group={username}
WorkingDirectory={root}
EnvironmentFile=-{env}
ExecStart={exec} {startup}
Restart=on-failure
RestartSec=3
KillSignal=SIGTERM
TimeoutStopSec=20
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full

[Install]
WantedBy=multi-user.target
"#,
        name = name,
        username = username,
        root = app_root_raw,
        env = env_path.to_string_lossy(),
        exec = exec,
        startup = startup,
    );
    let path = Path::new(UNIT_DIR).join(format!("{unit}.service"));
    util::write_atomic(&path, conf.as_bytes(), 0o644).await?;
    util::run_ok("systemctl", ["daemon-reload"]).await?;
    let out = util::run("systemctl", ["enable", "--now", unit.as_str()]).await?;
    if !out.status.success() {
        let _ = util::run("systemctl", ["disable", "--now", unit.as_str()]).await;
        return Err(AgentError::internal(format!(
            "Application failed to start: {}",
            util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 600)
        )));
    }
    Ok(json!({
        "created": true,
        "unit": unit,
        "name": name,
        "kind": kind,
        "port": port,
        "status": crate::ops::system::service_status(&unit),
        "url": format!("http://127.0.0.1:{port}"),
    }))
}

pub async fn action(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let name = validate_name(&util::str_param(&params, "name")?)?;
    let action = util::str_param(&params, "action")?;
    if !["start", "stop", "restart", "enable", "disable"].contains(&action.as_str()) {
        return Err(AgentError::bad_request(
            "invalid_action",
            "Unsupported application action",
        ));
    }
    let unit = unit_name(&username, &name);
    let unit_path = Path::new(UNIT_DIR).join(format!("{unit}.service"));
    if !unit_path.exists() {
        return Err(AgentError::not_found("Application not found"));
    }
    let _ = state;
    let out = util::run("systemctl", [action.as_str(), unit.as_str()]).await?;
    if !out.status.success() {
        return Err(AgentError::internal(format!(
            "systemctl {action} failed: {}",
            util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 500)
        )));
    }
    Ok(
        json!({ "action": action, "unit": unit, "status": crate::ops::system::service_status(&unit) }),
    )
}

pub async fn delete(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let name = validate_name(&util::str_param(&params, "name")?)?;
    let _ = state;
    let unit = unit_name(&username, &name);
    let _ = util::run("systemctl", ["disable", "--now", unit.as_str()]).await;
    let path = Path::new(UNIT_DIR).join(format!("{unit}.service"));
    let _ = tokio::fs::remove_file(&path).await;
    util::run_ok("systemctl", ["daemon-reload"]).await?;
    Ok(json!({ "deleted": true, "unit": unit }))
}

pub async fn status(state: &AppState, params: Value) -> AgentResult<Value> {
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let name = validate_name(&util::str_param(&params, "name")?)?;
    let _ = state;
    let unit = unit_name(&username, &name);
    Ok(json!({ "unit": unit, "status": crate::ops::system::service_status(&unit) }))
}

pub async fn logs(state: &AppState, params: Value) -> AgentResult<Value> {
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let name = validate_name(&util::str_param(&params, "name")?)?;
    let _ = state;
    let unit = unit_name(&username, &name);
    let lines = params
        .get("lines")
        .and_then(|v| v.as_u64())
        .unwrap_or(150)
        .clamp(1, 1000)
        .to_string();
    let out = util::run(
        "journalctl",
        ["-u", unit.as_str(), "-n", lines.as_str(), "--no-pager"],
    )
    .await?;
    Ok(json!({ "unit": unit, "lines": String::from_utf8_lossy(&out.stdout) }))
}
