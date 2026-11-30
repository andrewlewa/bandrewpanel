use serde_json::{json, Value};

use crate::error::{AgentError, AgentResult};
use crate::util;
use crate::AppState;

const CRON_DIR: &str = "/var/spool/cron/crontabs";

pub async fn run(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let command = util::validate_cron_command(&util::str_param(&params, "command")?)?;
    let _ = util::account_home(state, &username)?;
    let out = util::run(
        "runuser",
        [
            "-u",
            username.as_str(),
            "--",
            "/bin/sh",
            "-c",
            command.as_str(),
        ],
    )
    .await?;
    Ok(json!({
        "username": username,
        "exit_code": out.status.code(),
        "stdout": util::truncate(&String::from_utf8_lossy(&out.stdout), 20_000),
        "stderr": util::truncate(&String::from_utf8_lossy(&out.stderr), 20_000),
    }))
}

pub async fn sync(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let _ = util::account_home(state, &username)?;
    let jobs = params
        .get("jobs")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if jobs.len() > 200 {
        return Err(AgentError::bad_request(
            "too_many_jobs",
            "At most 200 cron jobs are allowed per account",
        ));
    }

    let mut body = String::new();
    body.push_str(&format!("# BPanel managed crontab for {username}\n"));
    body.push_str("SHELL=/bin/sh\n");
    body.push_str("PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin\n");
    body.push_str("MAILTO=\"\"\n\n");
    let mut written = 0usize;
    for job in &jobs {
        let minute =
            util::validate_cron_field(job.get("minute").and_then(|v| v.as_str()).unwrap_or("0"))?;
        let hour =
            util::validate_cron_field(job.get("hour").and_then(|v| v.as_str()).unwrap_or("*"))?;
        let day =
            util::validate_cron_field(job.get("day").and_then(|v| v.as_str()).unwrap_or("*"))?;
        let month =
            util::validate_cron_field(job.get("month").and_then(|v| v.as_str()).unwrap_or("*"))?;
        let weekday =
            util::validate_cron_field(job.get("weekday").and_then(|v| v.as_str()).unwrap_or("*"))?;
        let command =
            util::validate_cron_command(job.get("command").and_then(|v| v.as_str()).unwrap_or(""))?;
        let enabled = job.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
        if let Some(comment) = job.get("comment").and_then(|v| v.as_str()) {
            if !comment.is_empty() {
                body.push_str(&format!(
                    "# {}\n",
                    comment
                        .replace('\n', " ")
                        .chars()
                        .take(200)
                        .collect::<String>()
                ));
            }
        }
        if enabled {
            body.push_str(&format!(
                "{minute} {hour} {day} {month} {weekday} {command}\n"
            ));
            written += 1;
        } else {
            body.push_str(&format!(
                "# disabled: {minute} {hour} {day} {month} {weekday} {command}\n"
            ));
        }
    }

    tokio::fs::create_dir_all(CRON_DIR)
        .await
        .map_err(util::friendly_io)?;
    let path = std::path::Path::new(CRON_DIR).join(&username);
    util::write_atomic(&path, body.as_bytes(), 0o600).await?;
    let out = util::run("chown", ["root:crontab", path.to_string_lossy().as_ref()]).await?;
    if !out.status.success() {
        return Err(AgentError::internal("Could not set crontab ownership"));
    }
    let _ = util::run("systemctl", ["reload", "cron"]).await;
    let _ = util::run("systemctl", ["reload", "crond"]).await;
    Ok(json!({ "synced": true, "username": username, "jobs": written }))
}
