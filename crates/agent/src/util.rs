use std::{
    ffi::OsStr,
    path::{Component, Path, PathBuf},
    time::Duration,
};

use anyhow::{anyhow, bail, Context};
use tokio::process::Command;

use crate::{
    config::Config,
    error::{AgentError, AgentResult},
};

pub const RESERVED_USERS: &[&str] = &[
    "root",
    "admin",
    "administrator",
    "postgres",
    "mysql",
    "mariadb",
    "vmail",
    "www-data",
    "nobody",
    "system",
    "daemon",
    "bin",
    "sync",
    "mail",
    "ftp",
    "sshd",
    "nginx",
    "apache",
    "dovecot",
    "postfix",
    "bind",
    "redis",
];

pub fn validate_username(raw: &str) -> AgentResult<String> {
    let name = raw.trim();
    if name.len() < 3 || name.len() > 32 {
        return Err(AgentError::bad_request(
            "invalid_username",
            "Username must be 3-32 characters",
        ));
    }
    if !name
        .chars()
        .next()
        .map(|c| c.is_ascii_lowercase())
        .unwrap_or(false)
    {
        return Err(AgentError::bad_request(
            "invalid_username",
            "Username must start with a lowercase letter",
        ));
    }
    if !name
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
    {
        return Err(AgentError::bad_request(
            "invalid_username",
            "Username may contain only lowercase letters and digits",
        ));
    }
    if RESERVED_USERS.contains(&name) {
        return Err(AgentError::bad_request(
            "invalid_username",
            "That username is reserved",
        ));
    }
    Ok(name.to_string())
}

pub fn validate_ftp_username(raw: &str) -> AgentResult<String> {
    let name = raw.trim();
    if name.len() < 3 || name.len() > 32 {
        return Err(AgentError::bad_request(
            "invalid_username",
            "FTP username must be 3-32 characters",
        ));
    }
    if !name
        .chars()
        .next()
        .map(|c| c.is_ascii_lowercase())
        .unwrap_or(false)
    {
        return Err(AgentError::bad_request(
            "invalid_username",
            "FTP username must start with a lowercase letter",
        ));
    }
    if !name
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
    {
        return Err(AgentError::bad_request(
            "invalid_username",
            "FTP username may contain lowercase letters, digits and underscores",
        ));
    }
    if RESERVED_USERS.contains(&name) {
        return Err(AgentError::bad_request(
            "invalid_username",
            "That username is reserved",
        ));
    }
    Ok(name.to_string())
}

pub fn validate_domain(raw: &str) -> AgentResult<String> {
    let domain = raw.trim().trim_end_matches('.').to_ascii_lowercase();
    let check = domain.strip_prefix("*.").unwrap_or(&domain);
    if check.len() < 3 || check.len() > 253 {
        return Err(AgentError::bad_request(
            "invalid_domain",
            "Domain length is invalid",
        ));
    }
    if !check.contains('.') {
        return Err(AgentError::bad_request(
            "invalid_domain",
            "Enter a fully qualified domain name",
        ));
    }
    for label in check.split('.') {
        if label.is_empty() || label.len() > 63 {
            return Err(AgentError::bad_request(
                "invalid_domain",
                "Domain label length is invalid",
            ));
        }
        if label.starts_with('-') || label.ends_with('-') {
            return Err(AgentError::bad_request(
                "invalid_domain",
                "Domain labels cannot start or end with a hyphen",
            ));
        }
        if !label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
            return Err(AgentError::bad_request(
                "invalid_domain",
                "Domain contains invalid characters",
            ));
        }
    }
    let tld = check.rsplit('.').next().unwrap_or("");
    if tld.len() < 2 || tld.chars().all(|c| c.is_ascii_digit()) {
        return Err(AgentError::bad_request(
            "invalid_domain",
            "Top-level domain is invalid",
        ));
    }
    Ok(domain)
}

pub fn validate_email(raw: &str) -> AgentResult<String> {
    let email = raw.trim().to_ascii_lowercase();
    let (local, domain) = email
        .split_once('@')
        .ok_or_else(|| AgentError::bad_request("invalid_email", "Enter a valid email address"))?;
    if local.is_empty()
        || local.len() > 64
        || !local
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._+-".contains(c))
    {
        return Err(AgentError::bad_request(
            "invalid_email",
            "Email local part is invalid",
        ));
    }
    let domain = validate_domain(domain)?;
    Ok(format!("{local}@{domain}"))
}

pub fn validate_shell(shell: &str) -> AgentResult<String> {
    let allowed = [
        "/bin/bash",
        "/bin/sh",
        "/bin/dash",
        "/usr/sbin/nologin",
        "/bin/false",
        "/usr/local/bin/bpanel-sftp",
    ];
    if !allowed.contains(&shell) {
        return Err(AgentError::bad_request(
            "invalid_shell",
            "Unsupported login shell",
        ));
    }
    Ok(shell.to_string())
}

pub fn validate_php_version(version: &str) -> AgentResult<String> {
    let v = version.trim();
    if v.is_empty() {
        return Ok(String::new());
    }
    let mut parts = v.split('.');
    let major = parts.next().unwrap_or_default();
    let minor = parts.next().unwrap_or_default();
    let valid = !major.is_empty()
        && !minor.is_empty()
        && major.chars().all(|c| c.is_ascii_digit())
        && minor.chars().all(|c| c.is_ascii_digit())
        && parts.next().is_none();
    if !valid {
        return Err(AgentError::bad_request(
            "invalid_php",
            "PHP version must look like 8.3",
        ));
    }
    Ok(v.to_string())
}

pub fn validate_rel_path(raw: &str) -> AgentResult<String> {
    if raw.contains('\0') || raw.contains('\n') || raw.contains('\r') {
        return Err(AgentError::bad_request(
            "invalid_path",
            "Path contains invalid characters",
        ));
    }
    let trimmed = raw.trim_matches('/');
    if trimmed.starts_with('/') {
        return Err(AgentError::bad_request(
            "invalid_path",
            "Use a path relative to the account home directory",
        ));
    }
    for part in Path::new(trimmed).components() {
        match part {
            Component::Normal(_) | Component::CurDir => {}
            _ => {
                return Err(AgentError::bad_request(
                    "invalid_path",
                    "Path traversal is not allowed",
                ))
            }
        }
    }
    if trimmed.len() > 4096 {
        return Err(AgentError::bad_request("invalid_path", "Path is too long"));
    }
    Ok(trimmed.to_string())
}

pub fn account_home(_state: &crate::AppState, username: &str) -> AgentResult<PathBuf> {
    let user = validate_username(username)?;
    let passwd = std::fs::read_to_string("/etc/passwd")
        .map_err(|e| AgentError::internal(format!("cannot read /etc/passwd: {e}")))?;
    for line in passwd.lines() {
        let fields: Vec<&str> = line.split(':').collect();
        if fields.len() >= 6 && fields[0] == user {
            let home = PathBuf::from(fields[5]);
            if !home.is_absolute() {
                return Err(AgentError::internal("account home is not absolute"));
            }
            return Ok(home);
        }
    }
    Err(AgentError::not_found(format!(
        "System user {user} does not exist"
    )))
}

pub fn uid_gid(username: &str) -> AgentResult<(u32, u32)> {
    use nix::unistd::{Gid, Uid, User};
    let user = User::from_name(username)
        .map_err(|e| AgentError::internal(format!("user lookup failed: {e}")))?
        .ok_or_else(|| AgentError::not_found(format!("System user {username} does not exist")))?;
    Ok((user.uid.as_raw(), user.gid.as_raw()))
}

pub fn group_gid(name: &str) -> Option<u32> {
    use nix::unistd::Group;
    Group::from_name(name)
        .ok()
        .flatten()
        .map(|g| g.gid.as_raw())
}

pub async fn canonical_home(home: &Path) -> AgentResult<PathBuf> {
    tokio::fs::canonicalize(home)
        .await
        .map_err(|_| AgentError::not_found("Account home directory does not exist"))
}

pub async fn resolve_existing(home: &Path, rel: &str) -> AgentResult<PathBuf> {
    let rel = validate_rel_path(rel)?;
    let home_real = canonical_home(home).await?;
    let candidate = if rel.is_empty() {
        home_real.clone()
    } else {
        home_real.join(&rel)
    };
    let real = tokio::fs::canonicalize(&candidate)
        .await
        .map_err(|_| AgentError::not_found(format!("{rel} does not exist")))?;
    if !real.starts_with(&home_real) {
        return Err(AgentError::forbidden(
            "Path escapes the account home directory",
        ));
    }
    Ok(real)
}

pub async fn resolve_for_write(home: &Path, rel: &str) -> AgentResult<PathBuf> {
    let rel = validate_rel_path(rel)?;
    let home_real = canonical_home(home).await?;
    if rel.is_empty() {
        return Ok(home_real);
    }
    let candidate = home_real.join(&rel);
    let parent = candidate.parent().unwrap_or(&home_real);
    let mut probe = parent.to_path_buf();
    while !probe.exists() {
        probe = probe
            .parent()
            .map(|p| p.to_path_buf())
            .ok_or_else(|| AgentError::forbidden("Invalid path"))?;
    }
    let parent_real = tokio::fs::canonicalize(&probe)
        .await
        .map_err(|_| AgentError::forbidden("Invalid path"))?;
    if !parent_real.starts_with(&home_real) {
        return Err(AgentError::forbidden(
            "Path escapes the account home directory",
        ));
    }
    if candidate.exists() {
        let real = tokio::fs::canonicalize(&candidate)
            .await
            .map_err(|_| AgentError::forbidden("Invalid path"))?;
        if !real.starts_with(&home_real) {
            return Err(AgentError::forbidden(
                "Path escapes the account home directory",
            ));
        }
        return Ok(real);
    }
    Ok(candidate)
}

pub async fn run<I, S>(program: &str, args: I) -> AgentResult<std::process::Output>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    let mut cmd = Command::new(program);
    cmd.args(args);
    cmd.kill_on_drop(true);
    cmd.stdin(std::process::Stdio::null());
    let fut = cmd.output();
    match tokio::time::timeout(Duration::from_secs(180), fut).await {
        Ok(Ok(out)) => Ok(out),
        Ok(Err(e)) => Err(AgentError::internal(format!(
            "Failed to run {program}: {e}"
        ))),
        Err(_) => Err(AgentError::internal(format!("{program} timed out"))),
    }
}

pub async fn run_ok<I, S>(program: &str, args: I) -> AgentResult<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    let out = run(program, args).await?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        let stdout = String::from_utf8_lossy(&out.stdout);
        let detail = if stderr.trim().is_empty() {
            stdout
        } else {
            stderr
        };
        return Err(AgentError::internal(format!(
            "{program} failed: {}",
            truncate(detail.trim(), 900)
        )));
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

pub async fn run_stdin<I, S>(
    program: &str,
    args: I,
    input: &str,
) -> AgentResult<std::process::Output>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    use tokio::io::AsyncWriteExt;
    let mut child = Command::new(program)
        .args(args)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| AgentError::internal(format!("Failed to run {program}: {e}")))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(input.as_bytes())
            .await
            .map_err(|e| AgentError::internal(format!("stdin write failed: {e}")))?;
    }
    match tokio::time::timeout(Duration::from_secs(180), child.wait_with_output()).await {
        Ok(Ok(out)) => Ok(out),
        Ok(Err(e)) => Err(AgentError::internal(format!("{program} failed: {e}"))),
        Err(_) => Err(AgentError::internal(format!("{program} timed out"))),
    }
}

pub fn command_exists(name: &str) -> bool {
    if name.contains('/') {
        return Path::new(name).exists();
    }
    let mut paths: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    paths.extend(
        [
            "/usr/local/sbin",
            "/usr/local/bin",
            "/usr/sbin",
            "/usr/bin",
            "/sbin",
            "/bin",
        ]
        .map(PathBuf::from),
    );
    paths.iter().any(|dir| dir.join(name).is_file())
}

pub fn truncate(text: &str, max: usize) -> String {
    if text.len() <= max {
        text.to_string()
    } else {
        format!("{}…", &text[..max.min(text.len())])
    }
}

pub async fn write_atomic(path: &Path, data: impl AsRef<[u8]>, mode: u32) -> AgentResult<()> {
    use std::os::unix::fs::PermissionsExt;
    let dir = path
        .parent()
        .ok_or_else(|| AgentError::internal("file has no parent directory"))?;
    tokio::fs::create_dir_all(dir).await?;
    let tmp = dir.join(format!(
        ".{}.tmp-{}",
        path.file_name().and_then(|n| n.to_str()).unwrap_or("file"),
        uuid::Uuid::new_v4()
    ));
    tokio::fs::write(&tmp, data).await?;
    tokio::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(mode)).await?;
    tokio::fs::rename(&tmp, path).await?;
    Ok(())
}

pub fn set_owner(path: &Path, uid: u32, gid: u32) -> AgentResult<()> {
    nix::unistd::chown(
        path,
        Some(nix::unistd::Uid::from_raw(uid)),
        Some(nix::unistd::Gid::from_raw(gid)),
    )
    .map_err(|e| AgentError::internal(format!("chown failed: {e}")))
}

pub fn chown_best_effort(path: &Path, uid: u32, gid: u32) {
    let _ = nix::unistd::chown(
        path,
        Some(nix::unistd::Uid::from_raw(uid)),
        Some(nix::unistd::Gid::from_raw(gid)),
    );
}

pub fn read_os_pretty() -> String {
    std::fs::read_to_string("/etc/os-release")
        .ok()
        .and_then(|raw| {
            raw.lines()
                .find(|l| l.starts_with("PRETTY_NAME="))
                .map(|l| {
                    l.trim_start_matches("PRETTY_NAME=")
                        .trim_matches('"')
                        .to_string()
                })
        })
        .unwrap_or_else(|| "Linux".into())
}

pub fn read_kernel() -> String {
    std::fs::read_to_string("/proc/sys/kernel/osrelease")
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

pub fn read_uptime_seconds() -> u64 {
    std::fs::read_to_string("/proc/uptime")
        .ok()
        .and_then(|s| {
            s.split_whitespace()
                .next()
                .and_then(|v| v.parse::<f64>().ok())
        })
        .map(|v| v as u64)
        .unwrap_or(0)
}

pub fn read_load() -> (f64, f64, f64) {
    std::fs::read_to_string("/proc/loadavg")
        .ok()
        .and_then(|s| {
            let mut parts = s.split_whitespace();
            Some((
                parts.next()?.parse().ok()?,
                parts.next()?.parse().ok()?,
                parts.next()?.parse().ok()?,
            ))
        })
        .unwrap_or((0.0, 0.0, 0.0))
}

pub fn read_proc_net() -> (u64, u64) {
    let mut rx = 0u64;
    let mut tx = 0u64;
    if let Ok(raw) = std::fs::read_to_string("/proc/net/dev") {
        for line in raw.lines().skip(2) {
            if let Some((_, rest)) = line.split_once(':') {
                let cols: Vec<&str> = rest.split_whitespace().collect();
                if cols.len() >= 9 {
                    rx += cols[0].parse::<u64>().unwrap_or(0);
                    tx += cols[8].parse::<u64>().unwrap_or(0);
                }
            }
        }
    }
    (rx, tx)
}

/// SQL identifier quoting for the generated database/user names. Only [a-z0-9_] is accepted.
pub fn quote_ident(name: &str) -> AgentResult<String> {
    if name.is_empty()
        || name.len() > 64
        || !name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
    {
        return Err(AgentError::bad_request(
            "invalid_sql_identifier",
            "Database identifier contains unsupported characters",
        ));
    }
    Ok(format!("\"{name}\""))
}

pub fn quote_literal(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

pub fn validate_db_password(password: &str) -> AgentResult<String> {
    if password.len() < 10 || password.len() > 128 || password.chars().any(|c| c.is_control()) {
        return Err(AgentError::bad_request(
            "invalid_password",
            "Database password must be 10-128 printable characters",
        ));
    }
    Ok(password.to_string())
}

pub fn validate_cron_field(value: &str) -> AgentResult<String> {
    let v = value.trim();
    if v.is_empty()
        || v.len() > 64
        || !v
            .chars()
            .all(|c| c.is_ascii_digit() || matches!(c, '*' | '/' | ',' | '-'))
    {
        return Err(AgentError::bad_request(
            "invalid_cron",
            "Invalid cron expression",
        ));
    }
    Ok(v.to_string())
}

pub fn validate_cron_command(value: &str) -> AgentResult<String> {
    let v = value.trim();
    if v.is_empty() || v.len() > 2000 || v.contains('\n') || v.contains('\r') || v.contains('\0') {
        return Err(AgentError::bad_request(
            "invalid_command",
            "Cron command is invalid",
        ));
    }
    Ok(v.to_string())
}

pub fn ensure_within(base: &Path, candidate: &Path) -> AgentResult<()> {
    let base = base.canonicalize().unwrap_or_else(|_| base.to_path_buf());
    let candidate = candidate
        .canonicalize()
        .unwrap_or_else(|_| candidate.to_path_buf());
    if !candidate.starts_with(&base) {
        return Err(AgentError::forbidden(
            "Path is outside of the allowed directory",
        ));
    }
    Ok(())
}

pub fn parse_bool(value: Option<&serde_json::Value>, default: bool) -> bool {
    value.and_then(|v| v.as_bool()).unwrap_or(default)
}

pub fn str_param(params: &serde_json::Value, key: &str) -> AgentResult<String> {
    params
        .get(key)
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .ok_or_else(|| {
            AgentError::bad_request("missing_param", format!("Missing parameter: {key}"))
        })
}

pub fn opt_str(params: &serde_json::Value, key: &str) -> Option<String> {
    params
        .get(key)
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
}

pub fn u64_param(params: &serde_json::Value, key: &str, default: u64) -> u64 {
    params.get(key).and_then(|v| v.as_u64()).unwrap_or(default)
}

pub fn i64_param(params: &serde_json::Value, key: &str, default: i64) -> i64 {
    params.get(key).and_then(|v| v.as_i64()).unwrap_or(default)
}

pub fn context(msg: &str) -> anyhow::Error {
    anyhow!(msg.to_string())
}

pub trait ContextExt<T> {
    fn ctx(self, msg: &str) -> Result<T, AgentError>;
}

impl<T, E: std::fmt::Display> ContextExt<T> for Result<T, E> {
    fn ctx(self, msg: &str) -> Result<T, AgentError> {
        self.map_err(|e| AgentError::internal(format!("{msg}: {e}")))
    }
}

pub fn parse_json<T: serde::de::DeserializeOwned>(
    value: serde_json::Value,
    what: &str,
) -> AgentResult<T> {
    serde_json::from_value(value)
        .map_err(|e| AgentError::bad_request("invalid_params", format!("Invalid {what}: {e}")))
}

pub fn build_args<const N: usize>(args: [&str; N]) -> Vec<String> {
    args.iter().map(|s| s.to_string()).collect()
}

pub fn require_root() -> AgentResult<()> {
    if !nix::unistd::Uid::effective().is_root() {
        return Err(AgentError::forbidden(
            "The agent must run as root for this operation",
        ));
    }
    Ok(())
}

pub fn service_active(name: &str) -> String {
    std::process::Command::new("systemctl")
        .args(["is-active", name])
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "unknown".into())
}

pub fn file_exists(path: &str) -> bool {
    Path::new(path).exists()
}

pub fn dir_size_sync(path: &Path) -> u64 {
    walkdir::WalkDir::new(path)
        .follow_links(false)
        .into_iter()
        .filter_map(|e| e.ok())
        .filter_map(|e| e.metadata().ok())
        .filter(|m| m.is_file())
        .map(|m| m.len())
        .sum()
}

pub async fn du_bytes(home: &Path) -> u64 {
    let home = home.to_path_buf();
    tokio::task::spawn_blocking(move || dir_size_sync(&home))
        .await
        .unwrap_or(0)
}

pub fn iso_now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

pub fn db_err(context: &str, err: impl std::fmt::Display) -> AgentError {
    AgentError::internal(format!("{context}: {err}"))
}

pub fn normalize_docroot(
    state: &crate::AppState,
    username: &str,
    raw: &str,
) -> AgentResult<String> {
    let home = state.config.home_root.join(validate_username(username)?);
    let candidate = PathBuf::from(raw);
    if !candidate.is_absolute() || !candidate.starts_with(&home) {
        return Err(AgentError::bad_request(
            "invalid_docroot",
            "Document root must be inside the account home directory",
        ));
    }
    let rel = candidate
        .strip_prefix(&home)
        .map_err(|_| AgentError::bad_request("invalid_docroot", "Invalid document root"))?;
    let s = rel.to_string_lossy().to_string();
    let s = validate_rel_path(&s)?;
    Ok(if s.is_empty() {
        home.to_string_lossy().to_string()
    } else {
        home.join(s).to_string_lossy().to_string()
    })
}

pub fn parse_quota_mb(raw: &str) -> i64 {
    raw.trim().parse::<i64>().unwrap_or(0)
}

pub async fn ensure_dir_owned(path: &Path, uid: u32, gid: u32, mode: u32) -> AgentResult<()> {
    use std::os::unix::fs::PermissionsExt;
    tokio::fs::create_dir_all(path).await?;
    tokio::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).await?;
    set_owner(path, uid, gid)?;
    Ok(())
}

pub fn home_root(config: &Config) -> &Path {
    &config.home_root
}

pub fn friendly_io(err: std::io::Error) -> AgentError {
    match err.kind() {
        std::io::ErrorKind::NotFound => AgentError::not_found("File or directory not found"),
        std::io::ErrorKind::PermissionDenied => AgentError::forbidden("Permission denied"),
        std::io::ErrorKind::AlreadyExists => {
            AgentError::conflict("That file or directory already exists")
        }
        _ => AgentError::internal(format!("Filesystem error: {err}")),
    }
}

pub fn is_root_path(path: &Path) -> bool {
    path == Path::new("/")
}

pub fn check_not_symlink(path: &Path) -> AgentResult<()> {
    if let Ok(meta) = std::fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            return Err(AgentError::forbidden("Symbolic links are not allowed here"));
        }
    }
    Ok(())
}

pub fn sql_escape(value: &str) -> String {
    value.replace('\\', "\\\\").replace('\'', "\\'")
}

pub fn now_ts() -> i64 {
    chrono::Utc::now().timestamp()
}

pub fn validate_hostname(host: &str) -> AgentResult<String> {
    let h = host.trim();
    if h.len() < 1 || h.len() > 253 || h.contains(' ') || h.contains('\n') {
        return Err(AgentError::bad_request(
            "invalid_hostname",
            "Invalid hostname",
        ));
    }
    if !h
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == ':')
    {
        return Err(AgentError::bad_request(
            "invalid_hostname",
            "Invalid hostname",
        ));
    }
    Ok(h.to_string())
}

pub fn which_first(candidates: &[&str]) -> Option<String> {
    candidates
        .iter()
        .find(|c| command_exists(c))
        .map(|s| s.to_string())
}

pub fn read_first_line(path: &str) -> Option<String> {
    std::fs::read_to_string(path)
        .ok()?
        .lines()
        .next()
        .map(|s| s.trim().to_string())
}

pub fn dir_contains(base: &Path, needle: &Path) -> bool {
    needle.starts_with(base)
}

pub fn ensure_no_control(value: &str, what: &str) -> AgentResult<()> {
    if value.chars().any(|c| c.is_control()) {
        return Err(AgentError::bad_request(
            "invalid_input",
            format!("{what} contains control characters"),
        ));
    }
    Ok(())
}

pub fn cmd_err(cmd: &str, e: std::io::Error) -> anyhow::Error {
    anyhow!("{cmd}: {e}")
}

pub fn context_msg<T>(res: Result<T, std::io::Error>, msg: &str) -> AgentResult<T> {
    res.map_err(|e| AgentError::internal(format!("{msg}: {e}")))
}

pub fn to_utf8(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).to_string()
}

pub fn file_mode(path: &Path) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .map(|m| m.permissions().mode() & 0o777)
        .unwrap_or(0o644)
}

pub fn symlink_meta(path: &Path) -> AgentResult<std::fs::Metadata> {
    std::fs::symlink_metadata(path).map_err(friendly_io)
}

pub fn path_str(path: &Path) -> String {
    path.to_string_lossy().to_string()
}

pub fn sql_ident_ok(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 63
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

pub fn require(condition: bool, code: &str, message: &str) -> AgentResult<()> {
    if condition {
        Ok(())
    } else {
        Err(AgentError::bad_request(code, message))
    }
}

pub fn anyhow_ctx<T>(res: Result<T, std::io::Error>, msg: &str) -> anyhow::Result<T> {
    res.with_context(|| msg.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usernames_are_strict() {
        assert!(validate_username("acme").is_ok());
        assert!(validate_username("acme2").is_ok());
        assert!(validate_username("Acme").is_err());
        assert!(validate_username("root").is_err());
        assert!(validate_username("a").is_err());
        assert!(validate_username("../etc").is_err());
    }

    #[test]
    fn ftp_usernames_allow_underscores() {
        assert!(validate_ftp_username("acme_deploy").is_ok());
        assert!(validate_ftp_username("acme-deploy").is_err());
        assert!(validate_ftp_username("_bad").is_err());
    }

    #[test]
    fn domains_are_validated() {
        assert!(validate_domain("example.com").is_ok());
        assert!(validate_domain("sub.example.co.uk").is_ok());
        assert!(validate_domain("bad domain.com").is_err());
        assert!(validate_domain("-bad.com").is_err());
        assert!(validate_domain("localhost").is_err());
    }

    #[test]
    fn emails_are_normalised() {
        assert_eq!(
            validate_email("Admin@Example.COM").unwrap(),
            "admin@example.com"
        );
        assert!(validate_email("not-an-email").is_err());
    }

    #[test]
    fn sql_literals_are_escaped() {
        assert_eq!(quote_literal("it's"), "'it''s'");
        assert!(quote_ident("bad-name").is_err());
        assert_eq!(quote_ident("good_name").unwrap(), "\"good_name\"");
    }

    #[test]
    fn db_passwords_reject_control_characters() {
        assert!(validate_db_password("GoodPass!2026").is_ok());
        assert!(validate_db_password("line\nbreak").is_err());
        assert!(validate_db_password("short").is_err());
    }
}
