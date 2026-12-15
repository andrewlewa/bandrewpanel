//! phpMyAdmin for MySQL/MariaDB with single-use signon tickets.
//!
//! phpMyAdmin never receives a password from the browser. The control plane
//! writes a short-lived ticket (MySQL user/password for exactly one database)
//! into a root-owned directory readable only by the dedicated `bpanel-pma`
//! group, then hands the user an opaque 64-hex id. The signon helper consumes
//! the ticket exactly once before it looks at the credentials.
//!
//! Isolation is enforced by MySQL: the ticket carries the tenant's own
//! database user, which only holds grants on `<account>_<db>`.

use std::path::Path;

use serde_json::{json, Value};

use crate::error::{AgentError, AgentResult};
use crate::util;
use crate::AppState;

const PMA_USER: &str = "bpanel-pma";
const PMA_GROUP: &str = "bpanel-pma";
const PMA_FPM_VERSION: &str = "8.3";
const PMA_POOL: &str = "/etc/php/8.3/fpm/pool.d/bpanel-pma.conf";
const PMA_POOL_SOCKET: &str = "/run/php/bpanel-pma.sock";
const PMA_CONFIG_DIR: &str = "/etc/phpmyadmin/conf.d";
const PMA_CONFIG: &str = "/etc/phpmyadmin/conf.d/99-bpanel.php";
const PMA_HELPERS: &str = "/usr/local/lib/bpanel-pma";
const PMA_WEBROOT: &str = "/usr/share/phpmyadmin";
const PMA_TICKET_DIR: &str = "/var/lib/bpanel/pma-tickets";
const PMA_SESSION_DIR: &str = "/var/lib/php/sessions-bpanel-pma";
const PMA_VHOST: &str = "/etc/nginx/sites-available/bpanel-pma";
const PMA_VHOST_ENABLED: &str = "/etc/nginx/sites-enabled/bpanel-pma";
const TICKET_DEFAULT_TTL: i64 = 60;
const TICKET_MAX_TTL: i64 = 300;

fn validate_ident(value: &str) -> AgentResult<String> {
    if value.is_empty()
        || value.len() > 64
        || !value.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    {
        return Err(AgentError::bad_request(
            "invalid_identifier",
            "Database and user names must be plain identifiers",
        ));
    }
    Ok(value.to_string())
}

fn random_hex(bytes: usize) -> AgentResult<String> {
    use std::io::Read;
    let mut buf = vec![0u8; bytes];
    std::fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut buf))
        .map_err(|e| AgentError::internal(format!("could not read system entropy: {e}")))?;
    Ok(hex::encode(buf))
}

/// 32 printable characters used once as phpMyAdmin's blowfish secret.
fn random_secret() -> AgentResult<String> {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    use std::io::Read;
    let mut buf = vec![0u8; 32];
    std::fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut buf))
        .map_err(|e| AgentError::internal(format!("could not read system entropy: {e}")))?;
    Ok(buf
        .iter()
        .map(|b| ALPHABET[*b as usize % ALPHABET.len()] as char)
        .collect())
}

fn existing_blowfish_secret(current: &str) -> Option<String> {
    // Reuse the secret across re-runs so open phpMyAdmin sessions stay valid.
    let marker = "$cfg['blowfish_secret'] = '";
    let rest = current.split_once(marker)?.1;
    let value = rest.split('\'').next()?;
    if value.len() >= 32 && value.chars().all(|c| c.is_ascii_alphanumeric()) {
        Some(value.to_string())
    } else {
        None
    }
}

fn pma_domain(state: &AppState) -> Option<String> {
    let raw = if !state.config.panel_domain.trim().is_empty() {
        state.config.panel_domain.clone()
    } else {
        state.config.panel_url.clone().unwrap_or_default()
    };
    let host = raw
        .split("://")
        .last()
        .unwrap_or(&raw)
        .split('/')
        .next()
        .unwrap_or("")
        .split(':')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if host.is_empty() {
        None
    } else {
        Some(format!("pma.{host}"))
    }
}

fn pma_url(state: &AppState) -> Option<String> {
    pma_domain(state).map(|domain| format!("https://{domain}"))
}

fn config_present() -> bool {
    Path::new(PMA_CONFIG).exists()
        && Path::new(PMA_VHOST).exists()
        && Path::new(PMA_TICKET_DIR).is_dir()
        && Path::new(PMA_HELPERS).is_dir()
}

async fn package_candidate() -> bool {
    let out = util::run("apt-cache", ["policy", "phpmyadmin"]).await;
    let Ok(out) = out else {
        return true;
    };
    if !out.status.success() {
        return false;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    text.lines()
        .any(|line| line.starts_with("  Candidate:") && !line.contains("(none)"))
}

async fn ensure_pma_user() -> AgentResult<u32> {
    if util::uid_gid(PMA_USER).is_err() {
        let out = util::run(
            "useradd",
            [
                "--system",
                "--no-create-home",
                "--shell",
                "/usr/sbin/nologin",
                "--user-group",
                PMA_USER,
            ],
        )
        .await?;
        if !out.status.success() {
            return Err(AgentError::internal(format!(
                "useradd failed: {}",
                util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 400)
            )));
        }
    }
    let (uid, _) = util::uid_gid(PMA_USER)?;
    util::group_gid(PMA_GROUP)
        .ok_or_else(|| AgentError::internal("the bpanel-pma group was not created"))?;
    Ok(uid)
}

fn pool_conf() -> String {
    format!(
        r#"; Managed by BPanel — phpMyAdmin pool, do not edit.
[bpanel-pma]
user = {PMA_USER}
group = {PMA_GROUP}
listen = {PMA_POOL_SOCKET}
listen.owner = www-data
listen.group = www-data
listen.mode = 0660
pm = ondemand
pm.max_children = 5
pm.process_idle_timeout = 10s
php_admin_value[open_basedir] = {PMA_WEBROOT}:{PMA_SESSION_DIR}:/tmp:{PMA_TICKET_DIR}
php_admin_value[session.save_path] = {PMA_SESSION_DIR}
php_admin_value[upload_tmp_dir] = /tmp
php_admin_value[post_max_size] = 256M
php_admin_value[upload_max_filesize] = 256M
php_admin_value[memory_limit] = 512M
php_admin_flag[display_errors] = off
php_admin_flag[log_errors] = on
"#
    )
}

fn pma_config(secret: &str) -> String {
    format!(
        r#"<?php
// Managed by BPanel — phpMyAdmin signon configuration, do not edit.
$cfg['blowfish_secret'] = '{secret}';

$cfg['Servers'][1]['auth_type'] = 'signon';
$cfg['Servers'][1]['SignonSession'] = 'bpanel_pma_signon';
$cfg['Servers'][1]['SignonURL'] = '/bpanel-signon.php';
$cfg['Servers'][1]['LogoutURL'] = '/bpanel-logout.php';
$cfg['Servers'][1]['host'] = '127.0.0.1';
$cfg['Servers'][1]['AllowNoPassword'] = false;
$cfg['Servers'][1]['pmadb'] = '';

// No tenant-controlled host, no shared configuration storage.
$cfg['AllowArbitraryServer'] = false;
$cfg['LoginCookieValidity'] = 900;
$cfg['TempDir'] = '/tmp';
$cfg['CheckConfigurationPermissions'] = true;
$cfg['ShowPhpInfo'] = false;
$cfg['ShowServerInfo'] = false;
"#
    )
}

fn signon_php() -> String {
    format!(
        r#"<?php
// Managed by BPanel — single-use one-time signon. Runs as {PMA_USER}.
$dir = '{PMA_TICKET_DIR}';

function bpanel_pma_fail(string $message, int $code = 403): void {{
    http_response_code($code);
    header('Content-Type: text/plain; charset=utf-8');
    header('Cache-Control: no-store');
    echo $message, "\n";
    exit;
}}

$raw = isset($_GET['t']) ? (string) $_GET['t'] : '';
if (!preg_match('/^[a-f0-9]{{64}}$/', $raw)) {{
    error_log('bpanel: pma signon rejected: malformed ticket');
    bpanel_pma_fail('Invalid or expired login link.');
}}

$path = $dir . '/' . $raw . '.json';
if (!is_file($path) || !is_readable($path)) {{
    error_log('bpanel: pma signon rejected: unknown ticket');
    bpanel_pma_fail('Invalid or expired login link.');
}}

// Single use: remove the ticket before anything else touches it. If it cannot
// be removed the link may already have been used, so refuse to continue.
$handle = @file_get_contents($path);
$removed = @unlink($path);
if ($removed !== true || $handle === false) {{
    error_log('bpanel: pma signon aborted: ticket could not be consumed');
    bpanel_pma_fail('Invalid or expired login link.');
}}

$ticket = json_decode($handle, true);
if (!is_array($ticket)) {{
    bpanel_pma_fail('Invalid or expired login link.');
}}
$expires = isset($ticket['expires']) ? (int) $ticket['expires'] : 0;
if ($expires > 0 && time() > $expires) {{
    bpanel_pma_fail('Invalid or expired login link.');
}}
$user = isset($ticket['user']) ? (string) $ticket['user'] : '';
$password = isset($ticket['password']) ? (string) $ticket['password'] : '';
$db = isset($ticket['db']) ? (string) $ticket['db'] : '';
if ($user === '' || $password === '' || $db === '') {{
    bpanel_pma_fail('Invalid or expired login link.');
}}

session_name('bpanel_pma_signon');
session_start();
$_SESSION['PMA_single_signon_user'] = $user;
$_SESSION['PMA_single_signon_password'] = $password;
$_SESSION['PMA_single_signon_host'] = '127.0.0.1';
session_write_close();

header('Location: /index.php?db=' . urlencode($db), true, 303);
"#
    )
}

fn logout_php() -> String {
    r#"<?php
// Managed by BPanel — phpMyAdmin signon logout.
session_name('bpanel_pma_signon');
if (session_status() === PHP_SESSION_ACTIVE) {
    session_start();
}
$_SESSION = array();
if (ini_get('session.use_cookies')) {
    $params = session_get_cookie_params();
    setcookie(session_name(), '', time() - 42000, $params['path'], $params['domain'], $params['secure'], $params['httponly']);
}
session_destroy();
header('Location: /', true, 303);
"#
    .to_string()
}

fn nginx_vhost(server_name: &str) -> String {
    format!(
        r#"# Managed by BPanel — phpMyAdmin edge, do not edit.
server {{
  listen 80;
  listen [::]:80;
  server_name {server_name};

  root {PMA_WEBROOT};
  index index.php;

  client_max_body_size 256m;

  add_header X-Frame-Options SAMEORIGIN;
  add_header X-Content-Type-Options nosniff;

  location = /bpanel-signon.php {{
    fastcgi_pass unix:{PMA_POOL_SOCKET};
    include fastcgi_params;
    fastcgi_param SCRIPT_FILENAME {PMA_HELPERS}/signon.php;
  }}

  location = /bpanel-logout.php {{
    fastcgi_pass unix:{PMA_POOL_SOCKET};
    include fastcgi_params;
    fastcgi_param SCRIPT_FILENAME {PMA_HELPERS}/logout.php;
  }}

  location ~ ^/(setup|examples|sql|test)/ {{
    deny all;
  }}

  location ~ ^/(config\.inc\.php|libraries|tmp)/ {{
    deny all;
  }}

  location / {{
    try_files $uri $uri/ =404;
  }}

  location ~ \.php$ {{
    fastcgi_pass unix:{PMA_POOL_SOCKET};
    include snippets/fastcgi-php.conf;
  }}
}}
"#
    )
}

async fn write_pma_config() -> AgentResult<()> {
    use std::os::unix::fs::PermissionsExt;
    tokio::fs::create_dir_all(PMA_CONFIG_DIR).await?;
    let current = tokio::fs::read_to_string(PMA_CONFIG)
        .await
        .unwrap_or_default();
    let secret = existing_blowfish_secret(&current)
        .map(Ok)
        .unwrap_or_else(random_secret)?;
    let path = Path::new(PMA_CONFIG);
    let tmp = path.with_file_name(".99-bpanel.php.tmp");
    tokio::fs::write(&tmp, pma_config(&secret).as_bytes()).await?;
    tokio::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600)).await?;
    let gid = util::group_gid(PMA_GROUP)
        .ok_or_else(|| AgentError::internal("the bpanel-pma group is missing"))?;
    util::set_owner(&tmp, 0, gid)?;
    tokio::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o640)).await?;
    tokio::fs::rename(&tmp, path).await?;
    Ok(())
}

async fn write_helpers() -> AgentResult<()> {
    util::ensure_dir_owned(
        Path::new(PMA_HELPERS),
        0,
        util::group_gid(PMA_GROUP)
            .ok_or_else(|| AgentError::internal("the bpanel-pma group is missing"))?,
        0o750,
    )
    .await?;
    let gid = util::group_gid(PMA_GROUP)
        .ok_or_else(|| AgentError::internal("the bpanel-pma group is missing"))?;
    for (name, body) in [("signon.php", signon_php()), ("logout.php", logout_php())] {
        let path = Path::new(PMA_HELPERS).join(name);
        util::write_atomic(&path, body.as_bytes(), 0o640).await?;
        util::set_owner(&path, 0, gid)?;
    }
    Ok(())
}

async fn reload_php_fpm() -> AgentResult<()> {
    let binary = format!("php-fpm{PMA_FPM_VERSION}");
    if util::command_exists(&binary) {
        let check = util::run(&binary, ["-t"]).await?;
        if !check.status.success() {
            return Err(AgentError::bad_request(
                "php_config_invalid",
                util::truncate(
                    &format!(
                        "{}{}",
                        String::from_utf8_lossy(&check.stdout),
                        String::from_utf8_lossy(&check.stderr)
                    ),
                    800,
                ),
            ));
        }
    }
    let unit = format!("php{PMA_FPM_VERSION}-fpm");
    let _ = util::run("systemctl", ["enable", unit.as_str()]).await;
    let reload = util::run("systemctl", ["reload-or-restart", unit.as_str()]).await?;
    if !reload.status.success() {
        return Err(AgentError::internal(format!(
            "Could not reload {unit}: {}",
            util::truncate(String::from_utf8_lossy(&reload.stderr).trim(), 500)
        )));
    }
    Ok(())
}

async fn install_nginx_vhost(server_name: &str) -> AgentResult<()> {
    let avail = Path::new(PMA_VHOST);
    let enabled = Path::new(PMA_VHOST_ENABLED);
    let previous = tokio::fs::read(avail).await.ok();
    util::write_atomic(avail, nginx_vhost(server_name).as_bytes(), 0o644).await?;
    if !enabled.exists() {
        tokio::fs::create_dir_all("/etc/nginx/sites-enabled").await?;
        std::os::unix::fs::symlink(avail, enabled).map_err(|e| {
            AgentError::internal(format!("could not enable the phpMyAdmin site: {e}"))
        })?;
    }
    let test = util::run("nginx", ["-t"]).await?;
    if !test.status.success() {
        match previous {
            Some(bytes) => {
                let _ = util::write_atomic(avail, &bytes, 0o644).await;
            }
            None => {
                let _ = tokio::fs::remove_file(avail).await;
                let _ = tokio::fs::remove_file(enabled).await;
            }
        }
        return Err(AgentError::internal(format!(
            "nginx rejected the phpMyAdmin vhost: {}",
            util::truncate(
                &format!(
                    "{}{}",
                    String::from_utf8_lossy(&test.stdout),
                    String::from_utf8_lossy(&test.stderr)
                ),
                1200
            )
        )));
    }
    let reload = util::run("systemctl", ["reload", "nginx"]).await?;
    if !reload.status.success() {
        let restart = util::run("systemctl", ["restart", "nginx"]).await?;
        if !restart.status.success() {
            return Err(AgentError::internal("nginx could not be reloaded"));
        }
    }
    Ok(())
}

async fn certbot_certificate(domain: &str, email: Option<&str>) -> Option<String> {
    let email = email
        .map(|e| e.trim().to_string())
        .filter(|e| e.contains('@'))
        .or_else(|| {
            std::env::var("BPANEL_ACME_EMAIL")
                .ok()
                .filter(|e| e.contains('@'))
        });
    let Some(email) = email else {
        return Some("Serving HTTP only: no ACME email was provided for TLS".into());
    };
    if !util::command_exists("certbot") {
        return Some("TLS was not requested: certbot is not installed on this node".into());
    }
    let out = util::run(
        "certbot",
        [
            "--nginx",
            "-d",
            domain,
            "--redirect",
            "-n",
            "--agree-tos",
            "-m",
            email.as_str(),
            "--keep-until-expiring",
        ],
    )
    .await;
    match out {
        Ok(out) if out.status.success() => None,
        Ok(out) => Some(format!(
            "Serving HTTP only: certbot could not obtain a certificate for {domain} ({})",
            util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 400)
        )),
        Err(_) => Some(format!(
            "Serving HTTP only: certbot could not be run for {domain}"
        )),
    }
}

pub async fn enable(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    if !package_candidate().await {
        return Err(AgentError::internal(
            "phpMyAdmin is not available from the configured package repositories",
        ));
    }
    let install = util::run(
        "apt-get",
        [
            "install",
            "-y",
            "--no-install-recommends",
            "phpmyadmin",
            "php-fpm",
        ],
    )
    .await?;
    if !install.status.success() {
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&install.stdout),
            String::from_utf8_lossy(&install.stderr)
        );
        if text.contains("has no installation candidate")
            || text.contains("Unable to locate package phpmyadmin")
        {
            return Err(AgentError::internal(
                "phpMyAdmin is not available from the configured package repositories",
            ));
        }
        return Err(AgentError::internal(format!(
            "phpMyAdmin could not be installed: {}",
            util::truncate(text.trim(), 900)
        )));
    }

    ensure_pma_user().await?;
    let gid = util::group_gid(PMA_GROUP)
        .ok_or_else(|| AgentError::internal("the bpanel-pma group is missing"))?;
    let (pma_uid, _) = util::uid_gid(PMA_USER)?;

    util::write_atomic(Path::new(PMA_POOL), pool_conf().as_bytes(), 0o644).await?;
    util::ensure_dir_owned(Path::new(PMA_TICKET_DIR), 0, gid, 0o750).await?;
    util::ensure_dir_owned(Path::new(PMA_SESSION_DIR), pma_uid, gid, 0o700).await?;

    write_pma_config().await?;
    write_helpers().await?;
    reload_php_fpm().await?;

    let mut warning: Option<String> = None;
    let url = match pma_domain(state) {
        Some(domain) => {
            install_nginx_vhost(&domain).await?;
            let email = util::opt_str(&params, "email");
            warning = certbot_certificate(&domain, email.as_deref()).await;
            Some(format!("https://{domain}"))
        }
        None => None,
    };

    let mut data = json!({ "enabled": true, "url": Value::Null });
    if let Some(url) = &url {
        data["url"] = json!(url);
    }
    if let Some(warning) = warning {
        data["warning"] = json!(warning);
    }
    Ok(data)
}

pub async fn status(state: &AppState, _params: Value) -> AgentResult<Value> {
    let enabled = config_present();
    let url = if Path::new(PMA_VHOST).exists() {
        pma_url(state)
    } else {
        None
    };
    Ok(json!({ "enabled": enabled, "url": url }))
}

pub async fn ticket(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let user = validate_ident(&util::str_param(&params, "user")?)?;
    let db = validate_ident(&util::str_param(&params, "db")?)?;
    let password = util::str_param(&params, "password")?;
    if password.is_empty() || password.chars().any(|c| c.is_control()) {
        return Err(AgentError::bad_request(
            "invalid_password",
            "Database password is invalid",
        ));
    }
    let ttl = util::i64_param(&params, "ttl", TICKET_DEFAULT_TTL);
    let ttl = if ttl <= 0 {
        TICKET_DEFAULT_TTL
    } else {
        ttl.min(TICKET_MAX_TTL)
    };

    let gid = util::group_gid(PMA_GROUP)
        .ok_or_else(|| AgentError::unsupported("phpMyAdmin is not enabled on this node"))?;
    if !Path::new(PMA_TICKET_DIR).is_dir() || !Path::new(PMA_HELPERS).is_dir() {
        return Err(AgentError::unsupported(
            "phpMyAdmin is not enabled on this node",
        ));
    }
    let url = pma_url(state).ok_or_else(|| {
        AgentError::unsupported("phpMyAdmin has no public hostname configured for this node")
    })?;

    let id = random_hex(32)?;
    let dir = Path::new(PMA_TICKET_DIR);
    let payload = json!({
        "user": user,
        "password": password,
        "db": db,
        "expires": util::now_ts() + ttl,
    });
    let bytes = serde_json::to_vec(&payload)
        .map_err(|e| AgentError::internal(format!("could not encode the ticket: {e}")))?;
    let final_path = dir.join(format!("{id}.json"));
    let tmp_path = dir.join(format!("{id}.tmp"));
    {
        use std::io::Write;
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let mut file = std::fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o640)
            .open(&tmp_path)
            .map_err(util::friendly_io)?;
        file.write_all(&bytes)
            .map_err(|e| AgentError::internal(format!("could not write the ticket: {e}")))?;
        file.sync_all().ok();
        util::set_owner(&tmp_path, 0, gid)?;
        std::fs::set_permissions(&tmp_path, std::fs::Permissions::from_mode(0o640)).ok();
    }
    if let Err(err) = std::fs::rename(&tmp_path, &final_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(util::friendly_io(err));
    }

    Ok(json!({ "ticket": id, "url": url, "expires_in": ttl }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identifiers_are_strict() {
        assert!(validate_ident("acme_shop").is_ok());
        assert!(validate_ident("acme-shop").is_err());
        assert!(validate_ident("../etc").is_err());
        assert!(validate_ident("").is_err());
        assert!(validate_ident(&"a".repeat(65)).is_err());
    }

    #[test]
    fn generated_tickets_are_64_hex() {
        let id = random_hex(32).unwrap();
        assert_eq!(id.len(), 64);
        assert!(id.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn blowfish_secret_is_reused_when_present() {
        let secret = random_secret().unwrap();
        assert_eq!(secret.len(), 32);
        let conf = pma_config(&secret);
        assert_eq!(
            existing_blowfish_secret(&conf).as_deref(),
            Some(secret.as_str())
        );
        assert!(existing_blowfish_secret("<?php // nothing").is_none());
    }

    #[test]
    fn config_hardens_the_server() {
        let conf = pma_config(&random_secret().unwrap());
        assert!(conf.contains("$cfg['AllowArbitraryServer'] = false;"));
        assert!(conf.contains("$cfg['Servers'][1]['AllowNoPassword'] = false;"));
        assert!(conf.contains("$cfg['Servers'][1]['pmadb'] = '';"));
        assert!(conf.contains("$cfg['LoginCookieValidity'] = 900;"));
        assert!(!conf.contains("controlhost"));
        assert!(!conf.contains("controluser"));
        assert!(conf.contains("$cfg['Servers'][1]['auth_type'] = 'signon';"));
    }
}
