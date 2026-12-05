use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};

use crate::error::{AgentError, AgentResult};
use crate::util::{self, read_load, read_proc_net};
use crate::AppState;

const ALLOWED_SERVICES: &[&str] = &[
    "nginx",
    "lshttpd",
    "openlitespeed",
    "postfix",
    "dovecot",
    "named",
    "postgresql",
    "mariadb",
    "mysql",
    "cron",
    "ssh",
    "sshd",
    "vsftpd",
    "clamav-daemon",
    "redis-server",
    "fail2ban",
    "bpanel-agent",
];

const ALLOWED_ACTIONS: &[&str] = &[
    "start", "stop", "restart", "reload", "enable", "disable", "status",
];

pub async fn health(_state: &AppState) -> AgentResult<Value> {
    let capabilities = super::capabilities().await;
    let mut caps = serde_json::Map::new();
    for (name, present) in &capabilities {
        caps.insert((*name).to_string(), json!(present));
    }
    let php = super::php_versions().await;
    caps.insert("php_versions".into(), json!(php));

    let mut services = serde_json::Map::new();
    for (unit, _) in super::installed_services() {
        services.insert(unit.to_string(), json!(service_status(unit)));
    }
    if let Some(v) = php.first() {
        services.insert(
            format!("php{v}-fpm"),
            json!(service_status(&format!("php{v}-fpm"))),
        );
    }

    Ok(json!({
        "version": env!("CARGO_PKG_VERSION"),
        "hostname": hostname(),
        "os": util::read_os_pretty(),
        "kernel": util::read_kernel(),
        "uptime_seconds": util::read_uptime_seconds(),
        "capabilities": caps,
        "services": services,
        "agent": {
            "pid": std::process::id(),
            "started_at": util::iso_now(),
            "root": nix::unistd::Uid::effective().is_root(),
        }
    }))
}

fn hostname() -> String {
    std::fs::read_to_string("/etc/hostname")
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|_| "localhost".into())
}

pub fn service_status(unit: &str) -> String {
    let out = std::process::Command::new("systemctl")
        .args(["is-active", unit])
        .output();
    match out {
        Ok(o) => {
            let s = String::from_utf8_lossy(&o.stdout).trim().to_string();
            if s.is_empty() {
                "unknown".into()
            } else {
                s
            }
        }
        Err(_) => "unknown".into(),
    }
}

pub async fn info(_state: &AppState) -> AgentResult<Value> {
    let (mem_used, mem_total) = memory();
    let (disk_used, disk_total) = disk_usage_statvfs(Path::new("/"));
    let loads = read_load();
    let (rx, tx) = read_proc_net();
    let php = super::php_versions().await;
    Ok(json!({
        "hostname": hostname(),
        "os": util::read_os_pretty(),
        "kernel": util::read_kernel(),
        "cpu_cores": std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1),
        "memory": {"used": mem_used, "total": mem_total},
        "disk": {"used": disk_used, "total": disk_total},
        "network": {"rx": rx, "tx": tx},
        "load": [loads.0, loads.1, loads.2],
        "uptime_seconds": util::read_uptime_seconds(),
        "php_versions": php,
        "time": util::iso_now(),
        "timezone": std::fs::read_link("/etc/localtime").ok().and_then(|p| p.to_str().map(|s| s.replace("/usr/share/zoneinfo/", ""))).unwrap_or_else(|| "UTC".into()),
        "agent_version": env!("CARGO_PKG_VERSION"),
        "root": nix::unistd::Uid::effective().is_root(),
    }))
}

pub async fn metrics(_state: &AppState) -> AgentResult<Value> {
    let cpu = cpu_sample().await;
    let (mem_used, mem_total) = memory();
    let (disk_used, disk_total) = disk_usage_statvfs(Path::new("/"));
    let (rx, tx) = read_proc_net();
    let loads = read_load();
    let procs = count_processes();
    Ok(super::json_metrics(
        cpu,
        mem_used,
        mem_total,
        disk_used,
        disk_total,
        rx,
        tx,
        loads,
        procs,
        util::read_uptime_seconds(),
    ))
}

fn count_processes() -> usize {
    std::fs::read_dir("/proc")
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .filter(|e| {
                    e.file_name()
                        .to_string_lossy()
                        .chars()
                        .all(|c| c.is_ascii_digit())
                })
                .count()
        })
        .unwrap_or(0)
}

fn memory() -> (u64, u64) {
    let raw = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
    let mut total = 0u64;
    let mut available = 0u64;
    for line in raw.lines() {
        if let Some(rest) = line.strip_prefix("MemTotal:") {
            total = rest
                .split_whitespace()
                .next()
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or(0)
                * 1024;
        } else if let Some(rest) = line.strip_prefix("MemAvailable:") {
            available = rest
                .split_whitespace()
                .next()
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or(0)
                * 1024;
        }
    }
    (total.saturating_sub(available), total)
}

fn disk_usage_statvfs(path: &Path) -> (u64, u64) {
    match nix::sys::statvfs::statvfs(path) {
        Ok(st) => {
            let total = st.blocks() * st.fragment_size();
            let free = st.blocks_available() * st.fragment_size();
            (total.saturating_sub(free), total)
        }
        Err(_) => (0, 0),
    }
}

fn cpu_stat() -> Option<(u64, u64)> {
    let raw = std::fs::read_to_string("/proc/stat").ok()?;
    let line = raw.lines().next()?;
    let cols: Vec<u64> = line
        .split_whitespace()
        .skip(1)
        .filter_map(|v| v.parse().ok())
        .collect();
    if cols.len() < 4 {
        return None;
    }
    let idle = cols[3] + cols.get(4).copied().unwrap_or(0);
    let total: u64 = cols.iter().sum();
    Some((idle, total))
}

async fn cpu_sample() -> f32 {
    let Some((idle1, total1)) = cpu_stat() else {
        return 0.0;
    };
    tokio::time::sleep(Duration::from_millis(250)).await;
    let Some((idle2, total2)) = cpu_stat() else {
        return 0.0;
    };
    let d_total = total2.saturating_sub(total1) as f32;
    let d_idle = idle2.saturating_sub(idle1) as f32;
    if d_total <= 0.0 {
        0.0
    } else {
        (((d_total - d_idle) / d_total) * 1000.0).round() / 10.0
    }
}

fn user_map() -> HashMap<u32, String> {
    let mut map = HashMap::new();
    if let Ok(passwd) = std::fs::read_to_string("/etc/passwd") {
        for line in passwd.lines() {
            let fields: Vec<&str> = line.split(':').collect();
            if fields.len() >= 3 {
                if let Ok(uid) = fields[2].parse::<u32>() {
                    map.insert(uid, fields[0].to_string());
                }
            }
        }
    }
    map
}

pub async fn processes(_state: &AppState, params: Value) -> AgentResult<Value> {
    let limit = params
        .get("limit")
        .and_then(|v| v.as_u64())
        .unwrap_or(60)
        .min(300) as usize;
    let sort = params.get("sort").and_then(|v| v.as_str()).unwrap_or("cpu");
    let users = user_map();
    let uptime = util::read_uptime_seconds().max(1) as f64;
    let clk = unsafe { libc::sysconf(libc::_SC_CLK_TCK) }.max(1) as f64;
    let mut list = Vec::new();

    let Ok(dir) = std::fs::read_dir("/proc") else {
        return Ok(json!({"items": []}));
    };
    for entry in dir.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        let pid: u32 = match name.parse() {
            Ok(v) => v,
            Err(_) => continue,
        };
        let base = entry.path();
        let stat = match std::fs::read_to_string(base.join("stat")) {
            Ok(v) => v,
            Err(_) => continue,
        };
        let Some(close) = stat.rfind(')') else {
            continue;
        };
        let Some(open) = stat.find('(') else { continue };
        let comm = stat[open + 1..close].to_string();
        let rest: Vec<&str> = stat[close + 1..].split_whitespace().collect();
        if rest.len() < 22 {
            continue;
        }
        let state = rest[0];
        let utime: u64 = rest[11].parse().unwrap_or(0);
        let stime: u64 = rest[12].parse().unwrap_or(0);
        let rss_pages: u64 = rest[21].parse().unwrap_or(0);
        let status = std::fs::read_to_string(base.join("status")).unwrap_or_default();
        let uid = status
            .lines()
            .find(|l| l.starts_with("Uid:"))
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|v| v.parse::<u32>().ok())
            .unwrap_or(0);
        let cmdline = std::fs::read(base.join("cmdline")).unwrap_or_default();
        let command = String::from_utf8_lossy(&cmdline)
            .replace('\0', " ")
            .trim()
            .to_string();
        let cpu = (((utime + stime) as f64 / clk) / uptime * 100.0 * 10.0).round() / 10.0;
        list.push(json!({
            "pid": pid,
            "name": comm,
            "user": users.get(&uid).cloned().unwrap_or_else(|| uid.to_string()),
            "uid": uid,
            "state": state,
            "cpu_percent": cpu,
            "memory_bytes": rss_pages * 4096,
            "command": if command.is_empty() { comm.clone() } else { util::truncate(&command, 300) },
        }));
    }
    if sort == "memory" {
        list.sort_by_key(|p| {
            std::cmp::Reverse(p.get("memory_bytes").and_then(|v| v.as_u64()).unwrap_or(0))
        });
    } else {
        list.sort_by(|a, b| {
            b.get("cpu_percent")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0)
                .partial_cmp(&a.get("cpu_percent").and_then(|v| v.as_f64()).unwrap_or(0.0))
                .unwrap_or(std::cmp::Ordering::Equal)
        });
    }
    list.truncate(limit);
    Ok(json!({ "items": list, "total": list.len() }))
}

pub async fn kill(_state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let pid = params
        .get("pid")
        .and_then(|v| v.as_i64())
        .ok_or_else(|| AgentError::bad_request("missing_pid", "pid is required"))?;
    if pid <= 2 {
        return Err(AgentError::forbidden("Refusing to signal PID 1 or 2"));
    }
    if pid as u32 == std::process::id() {
        return Err(AgentError::forbidden("Refusing to signal the agent itself"));
    }
    let signal_name = params
        .get("signal")
        .and_then(|v| v.as_str())
        .unwrap_or("TERM");
    let sig = match signal_name {
        "TERM" => nix::sys::signal::Signal::SIGTERM,
        "KILL" => nix::sys::signal::Signal::SIGKILL,
        "HUP" => nix::sys::signal::Signal::SIGHUP,
        "INT" => nix::sys::signal::Signal::SIGINT,
        _ => {
            return Err(AgentError::bad_request(
                "invalid_signal",
                "Unsupported signal",
            ))
        }
    };
    nix::sys::signal::kill(nix::unistd::Pid::from_raw(pid as i32), sig)
        .map_err(|e| AgentError::internal(format!("kill failed: {e}")))?;
    Ok(json!({ "killed": true, "pid": pid, "signal": signal_name }))
}

pub async fn services_list(_state: &AppState) -> AgentResult<Value> {
    let mut items = Vec::new();
    for (unit, label) in super::installed_services() {
        items.push(json!({
            "name": unit,
            "display_name": label,
            "status": service_status(unit),
            "enabled": service_enabled(unit),
            "present": service_present(unit),
        }));
    }
    for v in super::php_versions().await {
        let unit = format!("php{v}-fpm");
        items.push(json!({
            "name": unit,
            "display_name": format!("PHP {v} FPM"),
            "status": service_status(&unit),
            "enabled": service_enabled(&unit),
            "present": service_present(&unit),
        }));
    }
    Ok(json!({ "items": items }))
}

fn service_present(unit: &str) -> bool {
    std::path::Path::new(&format!("/lib/systemd/system/{unit}.service")).exists()
        || std::path::Path::new(&format!("/usr/lib/systemd/system/{unit}.service")).exists()
}

fn service_enabled(unit: &str) -> bool {
    std::process::Command::new("systemctl")
        .args(["is-enabled", unit])
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim() == "enabled")
        .unwrap_or(false)
}

pub async fn services_action(_state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let unit = util::str_param(&params, "service")?;
    let action = util::str_param(&params, "action")?;
    let php_unit = unit
        .strip_prefix("php")
        .and_then(|rest| rest.strip_suffix("-fpm"))
        .is_some_and(|version| {
            let mut parts = version.split('.');
            let major = parts.next().unwrap_or_default();
            let minor = parts.next().unwrap_or_default();
            !major.is_empty()
                && !minor.is_empty()
                && major.chars().all(|c| c.is_ascii_digit())
                && minor.chars().all(|c| c.is_ascii_digit())
                && parts.next().is_none()
        });
    if !ALLOWED_SERVICES.contains(&unit.as_str()) && !php_unit {
        return Err(AgentError::forbidden(
            "That service is not managed by BPanel",
        ));
    }
    if !ALLOWED_ACTIONS.contains(&action.as_str()) {
        return Err(AgentError::bad_request(
            "invalid_action",
            "Unsupported service action",
        ));
    }
    let out = util::run("systemctl", [action.as_str(), unit.as_str()]).await?;
    if !out.status.success() {
        let msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(AgentError::internal(if msg.is_empty() {
            "systemctl failed".into()
        } else {
            msg
        }));
    }
    Ok(json!({ "service": unit, "action": action, "status": service_status(&unit) }))
}

pub async fn logs_tail(_state: &AppState, params: Value) -> AgentResult<Value> {
    let lines = params
        .get("lines")
        .and_then(|v| v.as_u64())
        .unwrap_or(200)
        .clamp(1, 2000);
    if let Some(unit) = params.get("unit").and_then(|v| v.as_str()) {
        if !ALLOWED_SERVICES.contains(&unit) && !unit.starts_with("php") {
            return Err(AgentError::forbidden("That unit is not available"));
        }
        let args = vec![
            "-u".to_string(),
            unit.to_string(),
            "-n".to_string(),
            lines.to_string(),
            "--no-pager".to_string(),
            "-o".to_string(),
            "short-iso".to_string(),
        ];
        let out = util::run("journalctl", args).await?;
        return Ok(json!({ "source": unit, "lines": String::from_utf8_lossy(&out.stdout) }));
    }
    let file = params
        .get("file")
        .and_then(|v| v.as_str())
        .unwrap_or("/var/log/syslog");
    let allowed = [
        "/var/log/syslog",
        "/var/log/auth.log",
        "/var/log/nginx/access.log",
        "/var/log/nginx/error.log",
        "/usr/local/lsws/logs/access.log",
        "/usr/local/lsws/logs/error.log",
        "/usr/local/lsws/logs/stderr.log",
        "/var/log/mail.log",
        "/var/log/bpanel/agent.log",
        "/var/log/dpkg.log",
    ];
    let canonical = std::fs::canonicalize(file).unwrap_or_else(|_| std::path::PathBuf::from(file));
    if !allowed.iter().any(|a| canonical == Path::new(a)) {
        return Err(AgentError::forbidden("That log file is not available"));
    }
    let content = tokio::fs::read_to_string(&canonical)
        .await
        .map_err(util::friendly_io)?;
    let all: Vec<&str> = content.lines().collect();
    let start = all.len().saturating_sub(lines as usize);
    Ok(json!({ "source": canonical.to_string_lossy(), "lines": all[start..].join("\n") }))
}

fn valid_pkg(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 80
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.' | '+' | ':'))
        && !name.starts_with('-')
}

pub async fn packages_search(_state: &AppState, params: Value) -> AgentResult<Value> {
    let q = util::str_param(&params, "q")?;
    if q.len() < 2
        || !q
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.' | '+' | '_' | ' '))
    {
        return Err(AgentError::bad_request(
            "invalid_query",
            "Enter at least two letters",
        ));
    }
    let out = util::run("apt-cache", ["search", "--names-only", &q]).await?;
    let mut items = Vec::new();
    for line in String::from_utf8_lossy(&out.stdout).lines().take(40) {
        if let Some((name, desc)) = line.split_once(" - ") {
            items.push(json!({ "name": name.trim(), "description": desc.trim() }));
        }
    }
    Ok(json!({ "items": items }))
}

pub async fn packages_install(_state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let packages = params
        .get("packages")
        .and_then(|v| v.as_array())
        .ok_or_else(|| AgentError::bad_request("missing_packages", "packages is required"))?;
    let names: Vec<String> = packages
        .iter()
        .filter_map(|v| v.as_str())
        .map(|s| s.to_string())
        .collect();
    if names.is_empty() || names.len() > 20 || !names.iter().all(|n| valid_pkg(n)) {
        return Err(AgentError::bad_request(
            "invalid_packages",
            "One or more package names are invalid",
        ));
    }
    let env = [("DEBIAN_FRONTEND", "noninteractive")];
    let mut cmd = tokio::process::Command::new("apt-get");
    cmd.args(["install", "-y", "--no-install-recommends"]);
    cmd.args(&names);
    cmd.envs(env);
    let out = tokio::time::timeout(Duration::from_secs(600), cmd.output())
        .await
        .map_err(|_| AgentError::internal("apt-get timed out"))??;
    if !out.status.success() {
        return Err(AgentError::internal(format!(
            "apt-get failed: {}",
            util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 800)
        )));
    }
    Ok(json!({ "installed": names }))
}

pub async fn packages_remove(_state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let packages = params
        .get("packages")
        .and_then(|v| v.as_array())
        .ok_or_else(|| AgentError::bad_request("missing_packages", "packages is required"))?;
    let names: Vec<String> = packages
        .iter()
        .filter_map(|v| v.as_str())
        .map(|s| s.to_string())
        .collect();
    let protected = [
        "systemd",
        "bash",
        "openssh-server",
        "postgresql",
        "postgresql-18",
        "nginx",
        "bpanel-agent",
        "linux-image-generic",
        "ubuntu-minimal",
    ];
    if names.is_empty()
        || names
            .iter()
            .any(|n| !valid_pkg(n) || protected.contains(&n.as_str()))
    {
        return Err(AgentError::forbidden("That package cannot be removed"));
    }
    let mut cmd = tokio::process::Command::new("apt-get");
    cmd.args(["remove", "-y"]);
    cmd.args(&names);
    cmd.env("DEBIAN_FRONTEND", "noninteractive");
    let out = tokio::time::timeout(Duration::from_secs(600), cmd.output())
        .await
        .map_err(|_| AgentError::internal("apt-get timed out"))??;
    if !out.status.success() {
        return Err(AgentError::internal(format!(
            "apt-get failed: {}",
            util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 800)
        )));
    }
    Ok(json!({ "removed": names }))
}

pub async fn updates_list(_state: &AppState) -> AgentResult<Value> {
    let out = util::run("apt-get", ["-s", "upgrade"]).await?;
    let text = String::from_utf8_lossy(&out.stdout);
    let mut items = Vec::new();
    for line in text.lines() {
        if line.starts_with("Inst ") {
            let mut parts = line.split_whitespace();
            parts.next();
            if let Some(name) = parts.next() {
                items.push(json!({ "package": name, "detail": util::truncate(line, 200) }));
            }
        }
    }
    Ok(json!({ "items": items, "count": items.len() }))
}

pub async fn updates_apply(_state: &AppState) -> AgentResult<Value> {
    util::require_root()?;
    let mut cmd = tokio::process::Command::new("apt-get");
    cmd.args(["upgrade", "-y"]);
    cmd.env("DEBIAN_FRONTEND", "noninteractive");
    let out = tokio::time::timeout(Duration::from_secs(1800), cmd.output())
        .await
        .map_err(|_| AgentError::internal("apt-get upgrade timed out"))??;
    if !out.status.success() {
        return Err(AgentError::internal(format!(
            "apt-get upgrade failed: {}",
            util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 800)
        )));
    }
    Ok(
        json!({ "updated": true, "output": util::truncate(&String::from_utf8_lossy(&out.stdout), 4000) }),
    )
}

pub async fn security_scan(_state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    if !util::command_exists("clamscan") {
        return Err(AgentError::unsupported(
            "ClamAV is not installed on this node",
        ));
    }
    let subject = util::str_param(&params, "subject")?;
    let target = if subject.starts_with('/') {
        let path = std::path::PathBuf::from(&subject);
        if !path.starts_with("/home") && !path.starts_with("/var/www") {
            return Err(AgentError::forbidden("Scan target must be under /home"));
        }
        path
    } else {
        util::account_home(_state, &subject)?
    };
    let out = util::run(
        "clamscan",
        [
            "-r",
            "--infected",
            "--no-summary",
            target.to_string_lossy().as_ref(),
        ],
    )
    .await?;
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let infected: Vec<String> = stdout
        .lines()
        .filter(|l| l.contains("FOUND"))
        .map(|l| l.trim().to_string())
        .collect();
    Ok(json!({
        "target": target,
        "infected": infected,
        "clean": infected.is_empty(),
        "exit_code": out.status.code(),
        "output": util::truncate(&stdout, 20_000),
    }))
}

pub async fn reboot(_state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let confirm = params.get("confirm").and_then(|v| v.as_str()).unwrap_or("");
    if confirm != "reboot" {
        return Err(AgentError::bad_request(
            "confirmation_required",
            "Send confirm=reboot to reboot the node",
        ));
    }
    tokio::spawn(async {
        tokio::time::sleep(Duration::from_secs(2)).await;
        let _ = tokio::process::Command::new("systemctl")
            .arg("reboot")
            .status()
            .await;
    });
    Ok(json!({ "rebooting": true }))
}

pub async fn hostname_set(_state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let hostname = util::validate_hostname(&util::str_param(&params, "hostname")?)?;
    if hostname.contains(':') || !hostname.contains('.') {
        return Err(AgentError::bad_request(
            "invalid_hostname",
            "Use a fully qualified hostname, for example node1.example.com",
        ));
    }
    util::run_ok("hostnamectl", ["set-hostname", hostname.as_str()]).await?;
    Ok(json!({ "hostname": hostname }))
}

pub async fn time_set(_state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let timezone = util::str_param(&params, "timezone")?;
    if !timezone
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '_' | '-' | '+'))
        || timezone.len() > 64
    {
        return Err(AgentError::bad_request(
            "invalid_timezone",
            "Invalid timezone",
        ));
    }
    let zones = util::run_ok("timedatectl", ["list-timezones"]).await?;
    if !zones.lines().any(|z| z.trim() == timezone) {
        return Err(AgentError::bad_request(
            "invalid_timezone",
            "Unknown timezone",
        ));
    }
    util::run_ok("timedatectl", ["set-timezone", timezone.as_str()]).await?;
    Ok(json!({ "timezone": timezone }))
}

pub async fn password_hash(_state: &AppState, params: Value) -> AgentResult<Value> {
    let password = util::str_param(&params, "password")?;
    if password.len() < 8 || password.len() > 200 || password.chars().any(|c| c.is_control()) {
        return Err(AgentError::bad_request(
            "invalid_password",
            "Password must be 8-200 printable characters",
        ));
    }
    let out = util::run_stdin(
        "openssl",
        ["passwd", "-6", "-stdin"],
        &format!("{password}\n"),
    )
    .await?;
    if !out.status.success() {
        return Err(AgentError::internal("Could not hash the password"));
    }
    let hash = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if !hash.starts_with("$6$") {
        return Err(AgentError::internal("Password hash format is unsupported"));
    }
    Ok(json!({ "hash": hash, "scheme": "sha512-crypt" }))
}

pub async fn disk_usage(_state: &AppState, params: Value) -> AgentResult<Value> {
    let mut items = Vec::new();
    let out = util::run("df", ["-P", "-k"]).await?;
    for line in String::from_utf8_lossy(&out.stdout).lines().skip(1) {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() >= 6 {
            items.push(json!({
                "filesystem": cols[0],
                "size_kb": cols[1].parse::<u64>().unwrap_or(0),
                "used_kb": cols[2].parse::<u64>().unwrap_or(0),
                "available_kb": cols[3].parse::<u64>().unwrap_or(0),
                "percent": cols[4],
                "mount": cols[5],
            }));
        }
    }
    let username = params.get("username").and_then(|v| v.as_str());
    let mut account = Value::Null;
    if let Some(user) = username {
        if let Ok(home) = util::account_home(_state, user) {
            let bytes = util::du_bytes(&home).await;
            let inodes = count_files(&home);
            account = json!({ "username": user, "home": home, "bytes": bytes, "inodes": inodes });
        }
    }
    Ok(json!({ "filesystems": items, "account": account }))
}

fn count_files(path: &Path) -> u64 {
    walkdir::WalkDir::new(path)
        .follow_links(false)
        .max_depth(12)
        .into_iter()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file())
        .count() as u64
}
