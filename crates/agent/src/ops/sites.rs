use std::collections::BTreeMap;
use std::net::IpAddr;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{AgentError, AgentResult};
use crate::util;
use crate::AppState;

const AVAILABLE: &str = "/etc/nginx/sites-available";
const ENABLED: &str = "/etc/nginx/sites-enabled";
const SSL_DIR: &str = "/etc/bpanel/ssl";
const PHP_RUN_DIR: &str = "/run/php";
const EXTRA_ROOT: &str = "/etc/nginx/bpanel/sites";
const OLS_VHOSTS: &str = "/usr/local/lsws/conf/vhosts";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SiteMeta {
    pub username: String,
    pub domain: String,
    pub docroot: String,
    #[serde(default)]
    pub home: String,
    pub kind: String,
    #[serde(default)]
    pub php_version: Option<String>,
    #[serde(default)]
    pub proxy_target: Option<String>,
    #[serde(default)]
    pub redirect_to: Option<String>,
    #[serde(default)]
    pub redirect_code: Option<u16>,
    #[serde(default)]
    pub force_https: bool,
    #[serde(default)]
    pub aliases: Vec<String>,
    #[serde(default)]
    pub ssl: bool,
    #[serde(default)]
    pub index_files: Vec<String>,
    #[serde(default)]
    pub php_ini: BTreeMap<String, String>,
    #[serde(default)]
    pub created_at: String,
}

fn site_dir(state: &AppState) -> PathBuf {
    state.config.state_dir.join("sites")
}

fn ols_mode(state: &AppState) -> bool {
    matches!(
        state.config.web_server.to_ascii_lowercase().as_str(),
        "openlitespeed" | "ols" | "nginx-ols" | "hybrid" | "ols-proxy"
    )
}

fn ols_direct(state: &AppState) -> bool {
    matches!(
        state.config.web_server.to_ascii_lowercase().as_str(),
        "openlitespeed" | "ols"
    )
}

fn ols_proxy(state: &AppState) -> bool {
    matches!(
        state.config.web_server.to_ascii_lowercase().as_str(),
        "nginx-ols" | "hybrid" | "ols-proxy"
    )
}

fn meta_path(state: &AppState, domain: &str) -> PathBuf {
    site_dir(state).join(format!("{domain}.json"))
}

fn suspended_marker(state: &AppState, domain: &str) -> PathBuf {
    state.config.state_dir.join("suspended-sites").join(domain)
}

fn require_nginx() -> AgentResult<()> {
    if !util::command_exists("nginx") {
        return Err(AgentError::unsupported(
            "nginx is not installed on this node",
        ));
    }
    Ok(())
}

/// Install a catch-all vhost so an HTTPS request for a hostname without its
/// own certificate never falls through to the panel's certificate and UI.
pub async fn ensure_default_https() -> AgentResult<()> {
    // The caller supplies no state; OpenLiteSpeed installation is initialized
    // from the agent's OLS startup path instead.
    if !util::command_exists("nginx") {
        return Ok(());
    }
    tokio::fs::create_dir_all(SSL_DIR).await?;
    let cert = Path::new(SSL_DIR).join("default.crt");
    let key = Path::new(SSL_DIR).join("default.key");
    if !cert.exists() || !key.exists() {
        let out = util::run(
            "openssl",
            [
                "req",
                "-x509",
                "-newkey",
                "rsa:2048",
                "-nodes",
                "-days",
                "3650",
                "-keyout",
                key.to_string_lossy().as_ref(),
                "-out",
                cert.to_string_lossy().as_ref(),
                "-subj",
                "/CN=bpanel.invalid",
                "-addext",
                "subjectAltName=DNS:bpanel.invalid",
            ],
        )
        .await?;
        if !out.status.success() {
            return Err(AgentError::internal(format!(
                "could not create the default TLS certificate: {}",
                util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 500)
            )));
        }
    }
    let config = r#"# Managed by BPanel — do not edit.
# Unmatched HTTP/HTTPS hostnames are rejected instead of exposing the panel.
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name _;
    return 404;
}
server {
    listen 443 ssl default_server;
    listen [::]:443 ssl default_server;
    server_name _;
    ssl_certificate /etc/bpanel/ssl/default.crt;
    ssl_certificate_key /etc/bpanel/ssl/default.key;
    ssl_protocols TLSv1.2 TLSv1.3;
    return 444;
}
"#;
    let path = Path::new("/etc/nginx/conf.d/00-bpanel-default.conf");
    if let Ok(current) = tokio::fs::read_to_string(path).await {
        if current == config {
            return Ok(());
        }
    }
    let previous = tokio::fs::read(path).await.ok();
    util::write_atomic(path, config.as_bytes(), 0o644).await?;
    let test = util::run("nginx", ["-t"]).await?;
    if !test.status.success() {
        match previous {
            Some(bytes) => {
                let _ = util::write_atomic(path, &bytes, 0o644).await;
            }
            None => {
                let _ = tokio::fs::remove_file(path).await;
            }
        }
        return Err(AgentError::internal(format!(
            "nginx rejected the default vhost: {}",
            util::truncate(String::from_utf8_lossy(&test.stderr).trim(), 800)
        )));
    }
    let _ = reload_nginx().await;
    Ok(())
}

fn ssl_cert(domain: &str) -> PathBuf {
    PathBuf::from(SSL_DIR).join(format!("{domain}.crt"))
}
fn ssl_key(domain: &str) -> PathBuf {
    PathBuf::from(SSL_DIR).join(format!("{domain}.key"))
}

fn validate_kind(kind: &str) -> AgentResult<String> {
    match kind {
        "php" | "static" | "proxy" | "redirect" => Ok(kind.to_string()),
        _ => Err(AgentError::bad_request(
            "invalid_kind",
            "Site type must be php, static, proxy or redirect",
        )),
    }
}

fn validate_url(value: &str, allow_relative: bool) -> AgentResult<String> {
    let v = value.trim();
    if v.is_empty()
        || v.len() > 500
        || v.chars()
            .any(|c| c.is_control() || c == ';' || c == '{' || c == '}' || c == ' ')
    {
        return Err(AgentError::bad_request("invalid_url", "Invalid URL"));
    }
    if allow_relative && v.starts_with('/') {
        return Ok(v.to_string());
    }
    if !(v.starts_with("http://") || v.starts_with("https://")) {
        return Err(AgentError::bad_request(
            "invalid_url",
            "URL must start with http:// or https://",
        ));
    }
    Ok(v.to_string())
}

fn server_names(meta: &SiteMeta) -> String {
    let mut names = vec![meta.domain.clone()];
    if !meta.domain.starts_with("*.") {
        names.push(format!("www.{}", meta.domain));
    }
    for a in &meta.aliases {
        if !names.contains(a) {
            names.push(a.clone());
        }
    }
    names.join(" ")
}

fn security_block() -> &'static str {
    r#"
    # BPanel hardening
    location ~ /\.(?!well-known) { deny all; }
    location ~* (?:\.(?:bak|conf|dist|fla|in[ci]|log|psd|sh|sql|sw[op])|~)$ { deny all; }
    location = /favicon.ico { log_not_found off; access_log off; }
    add_header X-Content-Type-Options nosniff always;
    add_header X-Frame-Options SAMEORIGIN always;
    add_header Referrer-Policy strict-origin-when-cross-origin always;
"#
}

fn app_location(meta: &SiteMeta) -> String {
    match meta.kind.as_str() {
        "php" => {
            let sock = format!("/run/php/bpanel-{}.sock", meta.username);
            format!(
                r#"
    location / {{
        try_files $uri $uri/ /index.php?$query_string;
    }}
    location ~ \.php$ {{
        try_files $uri =404;
        include fastcgi_params;
        fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name;
        fastcgi_param PATH_INFO $fastcgi_path_info;
        fastcgi_pass unix:{sock};
        fastcgi_read_timeout 120s;
        fastcgi_buffers 16 16k;
        fastcgi_buffer_size 32k;
    }}
"#
            )
        }
        "proxy" => {
            let target = meta.proxy_target.clone().unwrap_or_default();
            format!(
                r#"
    location / {{
        proxy_pass {target};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
    }}
"#
            )
        }
        "redirect" => {
            let target = meta.redirect_to.clone().unwrap_or_default();
            let code = meta.redirect_code.unwrap_or(301);
            let valid = [301u16, 302, 307, 308];
            let code = if valid.contains(&code) { code } else { 301 };
            format!("\n    return {code} {target};\n")
        }
        _ => "\n    try_files $uri $uri/ =404;\n".to_string(),
    }
}

fn index_line(meta: &SiteMeta) -> String {
    let mut files = meta.index_files.clone();
    files.retain(|f| {
        !f.is_empty()
            && f.len() <= 64
            && f.chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-')
    });
    if files.is_empty() {
        files = vec!["index.php".into(), "index.html".into(), "index.htm".into()];
    }
    format!("    index {};", files.join(" "))
}

fn extras_include(domain: &str) -> String {
    format!("    include {EXTRA_ROOT}/{domain}/bpanel.conf;")
}

/// `.htaccess` is executable configuration, so BPanel only accepts the
/// directives OpenLiteSpeed can safely apply inside a customer's own vhost.
/// Anything that can change PHP handlers, authentication, environment or
/// server modules is rejected before it reaches disk.
pub fn validate_htaccess(content: &str) -> Result<(), String> {
    if content.len() > 131_072 {
        return Err("The .htaccess file is too large (maximum 128 KB)".into());
    }
    if content.contains('\0') {
        return Err("The .htaccess file contains a NUL byte".into());
    }
    let mut ifmodule_depth = 0usize;
    for (index, raw) in content.lines().enumerate() {
        let line = raw.trim().trim_start_matches('\u{feff}').trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let number = index + 1;
        let lower = line.to_ascii_lowercase();
        if lower.starts_with("<ifmodule") {
            let inner = lower
                .trim_start_matches("<ifmodule")
                .trim_end_matches('>')
                .trim();
            if inner != "mod_rewrite.c" && inner != "mod_rewrite" {
                return Err(format!(
                    "Line {number}: only <IfModule mod_rewrite.c> is allowed"
                ));
            }
            ifmodule_depth += 1;
            continue;
        }
        if lower == "</ifmodule>" {
            if ifmodule_depth == 0 {
                return Err(format!("Line {number}: unexpected </IfModule>"));
            }
            ifmodule_depth -= 1;
            continue;
        }
        if line.starts_with('<') || line.ends_with('>') {
            return Err(format!(
                "Line {number}: Apache section directives are not allowed"
            ));
        }
        let directive = line
            .split_whitespace()
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        let allowed = matches!(
            directive.as_str(),
            "rewriteengine"
                | "rewritebase"
                | "rewritecond"
                | "rewriterule"
                | "options"
                | "directoryindex"
                | "errordocument"
                | "addtype"
                | "addencoding"
                | "adddefaultcharset"
                | "defaultlanguage"
                | "languagepriority"
                | "header"
        );
        if !allowed {
            return Err(format!(
                "Line {number}: directive `{directive}` is not allowed in a managed .htaccess file"
            ));
        }
        if directive == "options" {
            let options = lower.trim_start_matches("options").trim();
            if !matches!(
                options,
                "-indexes"
                    | "-multiviews"
                    | "-indexes -multiviews"
                    | "-multiviews -indexes"
                    | "+followsymlinks"
                    | "-followsymlinks"
            ) {
                return Err(format!(
                    "Line {number}: only safe Options flags are allowed (Indexes, MultiViews, FollowSymLinks)"
                ));
            }
        }
        if directive == "addtype"
            && (".php" == lower.split_whitespace().nth(1).unwrap_or("")
                || lower.contains(".phtml")
                || lower.contains(".phar")
                || lower.contains(".cgi"))
        {
            return Err(format!(
                "Line {number}: changing PHP/CGI type mappings is not allowed"
            ));
        }
        if directive == "rewriterule" {
            let flags = line
                .split('[')
                .nth(1)
                .and_then(|rest| rest.split(']').next())
                .unwrap_or("");
            if flags
                .split(',')
                .map(|flag| flag.trim().to_ascii_uppercase())
                .any(|flag| {
                    matches!(flag.as_str(), "P" | "PROXY" | "E" | "ENV")
                        || flag.starts_with("E=")
                        || flag.starts_with("ENV=")
                        || flag.starts_with("P=")
                })
            {
                return Err(format!(
                    "Line {number}: proxy and environment flags are not allowed in RewriteRule"
                ));
            }
        }
    }
    if ifmodule_depth != 0 {
        return Err("Unclosed <IfModule> block".into());
    }
    Ok(())
}

pub fn is_htaccess_path(path: &Path) -> bool {
    path.file_name().and_then(|name| name.to_str()) == Some(".htaccess")
}

pub fn htaccess_validation_required(state: &AppState) -> bool {
    ols_mode(state)
}

pub async fn reload_htaccess(state: &AppState) -> AgentResult<()> {
    if ols_mode(state) {
        crate::ops::ols::reload(state).await?;
    }
    Ok(())
}

/// A site's .htaccess changes the inline rewrite fallback, so regenerate the
/// matching OLS vhost (and the nginx edge when present) before reloading.
pub async fn refresh_htaccess(state: &AppState, target: &Path) -> AgentResult<()> {
    if !ols_mode(state) {
        return Ok(());
    }
    let mut dir = match tokio::fs::read_dir(site_dir(state)).await {
        Ok(dir) => dir,
        Err(_) => return reload_htaccess(state).await,
    };
    while let Ok(Some(entry)) = dir.next_entry().await {
        if entry.path().extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Ok(raw) = tokio::fs::read(entry.path()).await else {
            continue;
        };
        let Ok(meta) = serde_json::from_slice::<SiteMeta>(&raw) else {
            continue;
        };
        if target.file_name().and_then(|name| name.to_str()) == Some(".htaccess")
            && target.starts_with(Path::new(&meta.docroot))
        {
            return write_vhost(state, &meta).await;
        }
    }
    reload_htaccess(state).await
}

fn build_proxy_vhost(
    meta: &SiteMeta,
    with_ssl: bool,
    redirect_http: bool,
    modern_http2: bool,
    backend_http_port: u16,
    backend_https_port: u16,
) -> String {
    let logs = format!("{}/logs", meta.username_home());
    let access = format!("{logs}/{}.access.log", meta.domain);
    let error = format!("{logs}/{}.error.log", meta.domain);
    let body = format!(
        r#"# Managed by BPanel — nginx edge in front of OpenLiteSpeed for {domain}
server {{
    listen 80;
    listen [::]:80;
    server_name {names};
    root {root};
    server_tokens off;
    client_max_body_size 256m;
    access_log {access};
    error_log {error};

    # The ACME webroot stays on the nginx edge; customer traffic goes to OLS.
    location ^~ /.well-known/acme-challenge/ {{
        root {root};
        default_type text/plain;
        try_files $uri =404;
    }}

    location / {{
{http_action}
    }}

    # Never expose Apache control files directly; OLS reads them internally.
    location ~ /\.(?!well-known) {{ deny all; }}
    location ~* (?:\\.(?:bak|conf|dist|fla|in[ci]|log|psd|sh|sql|sw[op])|~)$ {{ deny all; }}
    location = /favicon.ico {{ log_not_found off; access_log off; }}
    add_header X-Content-Type-Options nosniff always;
    add_header X-Frame-Options SAMEORIGIN always;
    add_header Referrer-Policy strict-origin-when-cross-origin always;
}}
"#,
        domain = meta.domain,
        names = server_names(meta),
        root = meta.docroot,
        access = access,
        error = error,
        http_action = if with_ssl && redirect_http {
            "        return 301 https://$host$request_uri;".to_string()
        } else {
            proxy_location("http", backend_http_port)
        },
    );
    if !with_ssl {
        return body;
    }
    let mut out = body;
    let listen_443 = if modern_http2 {
        "listen 443 ssl;\n    listen [::]:443 ssl;"
    } else {
        "listen 443 ssl http2;\n    listen [::]:443 ssl http2;"
    };
    let http2_line = if modern_http2 { "    http2 on;\n" } else { "" };
    out.push_str(&format!(
        r#"
server {{
    {listen_443}
{http2_line}    server_name {names};
    root {root};
    server_tokens off;
    client_max_body_size 256m;
    access_log {access};
    error_log {error};
    ssl_certificate {cert};
    ssl_certificate_key {key};
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers HIGH:!aNULL:!MD5;
    ssl_session_cache shared:BPANEL_SSL:10m;
    ssl_session_timeout 1d;
    add_header Strict-Transport-Security "max-age=31536000" always;

    location ^~ /.well-known/acme-challenge/ {{
        root {root};
        default_type text/plain;
        try_files $uri =404;
    }}

    location / {{
{https_action}
    }}

    location ~ /\.(?!well-known) {{ deny all; }}
    location ~* (?:\\.(?:bak|conf|dist|fla|in[ci]|log|psd|sh|sql|sw[op])|~)$ {{ deny all; }}
    location = /favicon.ico {{ log_not_found off; access_log off; }}
    add_header X-Content-Type-Options nosniff always;
    add_header X-Frame-Options SAMEORIGIN always;
    add_header Referrer-Policy strict-origin-when-cross-origin always;
}}
"#,
        listen_443 = listen_443,
        http2_line = http2_line,
        names = server_names(meta),
        root = meta.docroot,
        access = access,
        error = error,
        cert = ssl_cert(&meta.domain).to_string_lossy(),
        key = ssl_key(&meta.domain).to_string_lossy(),
        https_action = proxy_location("https", backend_https_port),
    ));
    out
}

fn proxy_location(scheme: &str, port: u16) -> String {
    format!(
        r#"        proxy_pass {scheme}://127.0.0.1:{port};
        proxy_http_version 1.1;
        proxy_ssl_server_name on;
        proxy_ssl_name $host;
        proxy_ssl_verify off;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto {scheme};
        proxy_set_header X-Forwarded-Port $server_port;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 600s;
        proxy_send_timeout 600s;
        proxy_buffering off;"#
    )
}

fn build_vhost(meta: &SiteMeta, with_ssl: bool, redirect_http: bool, modern_http2: bool) -> String {
    let logs = format!("{}/logs", meta.username_home());
    let access = format!("{logs}/{}.access.log", meta.domain);
    let error = format!("{logs}/{}.error.log", meta.domain);
    let body = format!(
        r#"# Managed by BPanel — {domain}
server {{
    listen 80;
    listen [::]:80;
    server_name {names};
{http_redirect}
    root {root};
{index}
    client_max_body_size 256m;
    access_log {access};
    error_log {error};
{app}{security}{extras}
}}
"#,
        domain = meta.domain,
        names = server_names(meta),
        http_redirect = if with_ssl && redirect_http {
            "    return 301 https://$host$request_uri;".to_string()
        } else {
            String::new()
        },
        root = meta.docroot,
        index = index_line(meta),
        access = access,
        error = error,
        app = app_location(meta),
        security = security_block(),
        extras = extras_include(&meta.domain),
    );
    if !with_ssl {
        return body;
    }
    let mut out = body;
    let listen_443 = if modern_http2 {
        "listen 443 ssl;\n    listen [::]:443 ssl;"
    } else {
        "listen 443 ssl http2;\n    listen [::]:443 ssl http2;"
    };
    let http2_line = if modern_http2 { "    http2 on;\n" } else { "" };
    out.push_str(&format!(
        r#"
server {{
    {listen_443}
{http2_line}    server_name {names};
    root {root};
{index}
    client_max_body_size 256m;
    access_log {access};
    error_log {error};
    ssl_certificate {cert};
    ssl_certificate_key {key};
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers HIGH:!aNULL:!MD5;
    ssl_session_cache shared:BPANEL_SSL:10m;
    ssl_session_timeout 1d;
    add_header Strict-Transport-Security "max-age=31536000" always;
{app}{security}{extras}}}
"#,
        listen_443 = listen_443,
        http2_line = http2_line,
        names = server_names(meta),
        root = meta.docroot,
        index = index_line(meta),
        access = access,
        error = error,
        cert = ssl_cert(&meta.domain).to_string_lossy(),
        key = ssl_key(&meta.domain).to_string_lossy(),
        app = app_location(meta),
        security = security_block(),
        extras = extras_include(&meta.domain),
    ));
    out
}

impl SiteMeta {
    fn username_home(&self) -> String {
        if self.home.is_empty() {
            format!("/home/{}", self.username)
        } else {
            self.home.clone()
        }
    }
}

fn php_ini_lines(meta: &SiteMeta) -> String {
    const ALLOWED: &[&str] = &[
        "memory_limit",
        "upload_max_filesize",
        "post_max_size",
        "max_execution_time",
        "max_input_time",
        "max_input_vars",
        "max_file_uploads",
        "max_input_nesting_level",
        "error_reporting",
        "default_charset",
        "date.timezone",
        "session.gc_maxlifetime",
        "session.cookie_httponly",
        "session.use_strict_mode",
        "opcache.enable",
        "opcache.memory_consumption",
        "opcache.interned_strings_buffer",
        "opcache.max_accelerated_files",
        "opcache.validate_timestamps",
        "opcache.revalidate_freq",
        "short_open_tag",
        "allow_url_fopen",
        "expose_php",
        "zlib.output_compression",
        "realpath_cache_size",
        "realpath_cache_ttl",
    ];
    let mut values: BTreeMap<String, String> = BTreeMap::new();
    values.insert("memory_limit".into(), "512M".into());
    values.insert("upload_max_filesize".into(), "256M".into());
    values.insert("post_max_size".into(), "256M".into());
    values.insert("max_execution_time".into(), "300".into());
    for (key, value) in &meta.php_ini {
        if !ALLOWED.contains(&key.as_str()) || value.len() > 120 {
            continue;
        }
        let safe = !value.is_empty()
            && value
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || " ._-+:/&|~*".contains(c));
        if safe {
            values.insert(key.clone(), value.clone());
        }
    }
    values
        .into_iter()
        .map(|(k, v)| format!("php_admin_value[{k}] = {v}\n"))
        .collect()
}

fn pool_conf(meta: &SiteMeta, version: &str) -> String {
    let home = meta.username_home();
    format!(
        r#"; Managed by BPanel — PHP-FPM pool for {user}
[{user}]
user = {user}
group = {user}
listen = /run/php/bpanel-{user}.sock
listen.owner = www-data
listen.group = www-data
listen.mode = 0660
pm = ondemand
pm.max_children = 12
pm.process_idle_timeout = 15s
pm.max_requests = 500
request_terminate_timeout = 300s
php_admin_value[open_basedir] = {home}:/tmp:/usr/share/php
php_admin_value[upload_tmp_dir] = {home}/tmp
php_admin_value[sys_temp_dir] = {home}/tmp
php_admin_value[session.save_path] = {home}/tmp
php_admin_value[error_log] = {home}/logs/php-error.log
php_admin_flag[log_errors] = on
php_admin_flag[display_errors] = off
{php_extra}; {version}
"#,
        user = meta.username,
        home = home,
        php_extra = php_ini_lines(meta),
        version = version,
    )
}

async fn prune_orphan_php_pools(state: &AppState) {
    let Ok(mut versions) = tokio::fs::read_dir(&state.config.php_fpm_dir).await else {
        return;
    };
    while let Ok(Some(version)) = versions.next_entry().await {
        let pool_dir = version.path().join("fpm/pool.d");
        let Ok(mut pools) = tokio::fs::read_dir(&pool_dir).await else {
            continue;
        };
        while let Ok(Some(pool)) = pools.next_entry().await {
            let name = pool.file_name().to_string_lossy().to_string();
            let Some(username) = name
                .strip_prefix("bpanel-")
                .and_then(|n| n.strip_suffix(".conf"))
            else {
                continue;
            };
            if util::uid_gid(username).is_err() {
                let _ = tokio::fs::remove_file(pool.path()).await;
            }
        }
    }
}

async fn ensure_php_pool(state: &AppState, meta: &SiteMeta, version: &str) -> AgentResult<()> {
    prune_orphan_php_pools(state).await;
    let dir = format!("{}/{}/fpm/pool.d", state.config.php_fpm_dir, version);
    if !Path::new(&dir).is_dir() {
        return Err(AgentError::unsupported(format!(
            "PHP {version} is not installed on this node"
        )));
    }
    let path = PathBuf::from(&dir).join(format!("bpanel-{}.conf", meta.username));
    // The system user must exist before PHP-FPM reads this pool; otherwise the
    // master process fails to initialise and every site on the node is affected.
    let (uid, _) = util::uid_gid(&meta.username).map_err(|_| {
        AgentError::bad_request(
            "system_user_missing",
            format!("The system account {} does not exist", meta.username),
        )
    })?;
    if uid < 1000 {
        return Err(AgentError::bad_request(
            "system_user_invalid",
            "Refusing to create a PHP-FPM pool for a system account",
        ));
    }
    util::write_atomic(&path, pool_conf(meta, version).as_bytes(), 0o644).await?;
    let binary = format!("php-fpm{version}");
    if util::command_exists(&binary) {
        let check = util::run(&binary, ["-t"]).await?;
        if !check.status.success() {
            return Err(AgentError::bad_request(
                "php_config_invalid",
                util::truncate(String::from_utf8_lossy(&check.stderr).trim(), 800),
            ));
        }
    }
    let unit = format!("php{version}-fpm");
    let _ = util::run("systemctl", ["enable", unit.as_str()]).await;
    let reload = util::run("systemctl", ["reload-or-restart", unit.as_str()]).await?;
    if !reload.status.success() {
        let _ = tokio::fs::remove_file(&path).await;
        return Err(AgentError::internal(format!(
            "Could not reload {unit}: {}",
            util::truncate(String::from_utf8_lossy(&reload.stderr).trim(), 500)
        )));
    }
    Ok(())
}

async fn nginx_modern_http2() -> bool {
    let Ok(out) = util::run("nginx", ["-v"]).await else {
        return false;
    };
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    let Some(version) = text
        .split("nginx/")
        .nth(1)
        .and_then(|v| v.split_whitespace().next())
    else {
        return false;
    };
    let parts: Vec<u32> = version
        .split('.')
        .take(3)
        .filter_map(|p| p.parse().ok())
        .collect();
    if parts.len() < 3 {
        return false;
    }
    (parts[0], parts[1], parts[2]) >= (1, 25, 1)
}

async fn write_nginx_conf(meta: &SiteMeta, conf: String) -> AgentResult<()> {
    let avail = Path::new(AVAILABLE).join(format!("{}.conf", meta.domain));
    let enabled = Path::new(ENABLED).join(format!("{}.conf", meta.domain));
    let previous = tokio::fs::read(&avail).await.ok();
    util::write_atomic(&avail, conf.as_bytes(), 0o644).await?;
    if !enabled.exists() {
        tokio::fs::create_dir_all(ENABLED).await?;
        std::os::unix::fs::symlink(&avail, &enabled)
            .map_err(|e| AgentError::internal(format!("could not enable site: {e}")))?;
    }
    let test = util::run("nginx", ["-t"]).await?;
    if !test.status.success() {
        match previous {
            Some(bytes) => {
                let _ = util::write_atomic(&avail, &bytes, 0o644).await;
            }
            None => {
                let _ = tokio::fs::remove_file(&avail).await;
                let _ = tokio::fs::remove_file(&enabled).await;
            }
        }
        return Err(AgentError::bad_request(
            "vhost_invalid",
            util::truncate(
                &format!(
                    "{}{}",
                    String::from_utf8_lossy(&test.stdout),
                    String::from_utf8_lossy(&test.stderr)
                ),
                1200,
            ),
        ));
    }
    reload_nginx().await
}

async fn ensure_proxy_map() -> AgentResult<()> {
    let path = Path::new("/etc/nginx/conf.d/00-bpanel-proxy-map.conf");
    let content = "# Managed by BPanel — WebSocket upgrade map for OLS proxying.\n\
map $http_upgrade $connection_upgrade {\n    default upgrade;\n    ''      close;\n}\n";
    let current = tokio::fs::read_to_string(path).await.unwrap_or_default();
    if current != content {
        util::write_atomic(path, content.as_bytes(), 0o644).await?;
    }
    Ok(())
}

async fn write_nginx_proxy(state: &AppState, meta: &SiteMeta) -> AgentResult<()> {
    ensure_proxy_map().await?;
    let with_ssl = meta.ssl && ssl_cert(&meta.domain).exists() && ssl_key(&meta.domain).exists();
    let conf = build_proxy_vhost(
        meta,
        with_ssl,
        meta.force_https && with_ssl,
        nginx_modern_http2().await,
        state.config.backend_http_port,
        state.config.backend_https_port,
    );
    write_nginx_conf(meta, conf).await
}

async fn ensure_nginx_running() -> AgentResult<()> {
    let mut last_error = String::new();
    for _ in 0..8 {
        let active = util::run("systemctl", ["is-active", "--quiet", "nginx"])
            .await
            .map(|o| o.status.success())
            .unwrap_or(false);
        if active {
            let _ = util::run("systemctl", ["enable", "nginx"]).await;
            return reload_nginx().await;
        }
        let out = util::run("systemctl", ["enable", "--now", "nginx"]).await?;
        if out.status.success() {
            return Ok(());
        }
        last_error = util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 500);
        tokio::time::sleep(std::time::Duration::from_millis(700)).await;
    }
    Err(AgentError::internal(format!(
        "nginx could not start: {last_error}"
    )))
}

async fn write_vhost(state: &AppState, meta: &SiteMeta) -> AgentResult<()> {
    if ols_mode(state) {
        let value = serde_json::to_value(meta)
            .map_err(|_| AgentError::internal("Could not serialize site metadata"))?;
        crate::ops::ols::write_site_value(state, value).await?;
        if ols_proxy(state) {
            write_nginx_proxy(state, meta).await?;
            ensure_nginx_running().await?;
        }
        return Ok(());
    }
    let with_ssl = meta.ssl && ssl_cert(&meta.domain).exists() && ssl_key(&meta.domain).exists();
    let conf = build_vhost(
        meta,
        with_ssl,
        meta.force_https && with_ssl,
        nginx_modern_http2().await,
    );
    write_nginx_conf(meta, conf).await
}

/// Rebuild every nginx edge vhost from the site metadata. Used on agent
/// startup in `nginx-ols` mode so the edge and OLS never drift apart.
pub async fn sync_proxy_vhosts(state: &AppState) -> AgentResult<()> {
    if !ols_proxy(state) {
        return Ok(());
    }
    require_nginx()?;
    ensure_proxy_map().await?;
    let mut dir = match tokio::fs::read_dir(site_dir(state)).await {
        Ok(dir) => dir,
        Err(_) => return Ok(()),
    };
    while let Ok(Some(entry)) = dir.next_entry().await {
        if entry.path().extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Ok(raw) = tokio::fs::read(entry.path()).await else {
            continue;
        };
        let Ok(meta) = serde_json::from_slice::<SiteMeta>(&raw) else {
            continue;
        };
        if meta.domain.is_empty() || suspended_marker(state, &meta.domain).exists() {
            if !meta.domain.is_empty() {
                let _ = tokio::fs::remove_file(
                    Path::new(ENABLED).join(format!("{}.conf", meta.domain)),
                )
                .await;
            }
            continue;
        }
        // An orphaned metadata row must not break every other edge vhost.
        if !Path::new(&meta.docroot).is_dir() {
            let _ =
                tokio::fs::remove_file(Path::new(ENABLED).join(format!("{}.conf", meta.domain)))
                    .await;
            let _ =
                tokio::fs::remove_file(Path::new(AVAILABLE).join(format!("{}.conf", meta.domain)))
                    .await;
            continue;
        }
        let logs = Path::new(&meta.username_home()).join("logs");
        if tokio::fs::create_dir_all(&logs).await.is_err() {
            continue;
        }
        let with_ssl =
            meta.ssl && ssl_cert(&meta.domain).exists() && ssl_key(&meta.domain).exists();
        let conf = build_proxy_vhost(
            &meta,
            with_ssl,
            meta.force_https && with_ssl,
            nginx_modern_http2().await,
            state.config.backend_http_port,
            state.config.backend_https_port,
        );
        write_nginx_conf(&meta, conf).await?;
    }
    let test = util::run("nginx", ["-t"]).await?;
    if !test.status.success() {
        return Err(AgentError::internal(format!(
            "nginx rejected the OpenLiteSpeed edge configuration: {}",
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
    ensure_nginx_running().await
}

async fn reload_nginx() -> AgentResult<()> {
    let out = util::run("systemctl", ["reload", "nginx"]).await?;
    if !out.status.success() {
        let out2 = util::run("systemctl", ["restart", "nginx"]).await?;
        if !out2.status.success() {
            return Err(AgentError::internal("nginx could not be reloaded"));
        }
    }
    Ok(())
}

pub async fn create(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    require_nginx()?;
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let domain = util::validate_domain(&util::str_param(&params, "domain")?)?;
    if domain.starts_with("*.") {
        return Err(AgentError::bad_request(
            "invalid_domain",
            "Use the base domain and enable wildcard separately",
        ));
    }
    let docroot = util::normalize_docroot(state, &username, &util::str_param(&params, "docroot")?)?;
    let kind = validate_kind(params.get("kind").and_then(|v| v.as_str()).unwrap_or("php"))?;
    let php_version = util::validate_php_version(
        params
            .get("php_version")
            .and_then(|v| v.as_str())
            .unwrap_or(""),
    )
    .ok()
    .filter(|v| !v.is_empty());
    if kind == "php" && php_version.is_none() {
        return Err(AgentError::bad_request(
            "php_version_required",
            "Choose an installed PHP version",
        ));
    }
    let proxy_target = if kind == "proxy" {
        Some(validate_url(
            params
                .get("proxy_target")
                .and_then(|v| v.as_str())
                .unwrap_or(""),
            false,
        )?)
    } else {
        None
    };
    let redirect_to = if kind == "redirect" {
        Some(validate_url(
            params
                .get("redirect_to")
                .and_then(|v| v.as_str())
                .unwrap_or(""),
            true,
        )?)
    } else {
        None
    };
    let mut aliases = Vec::new();
    if let Some(arr) = params.get("aliases").and_then(|v| v.as_array()) {
        for a in arr.iter().filter_map(|v| v.as_str()).take(20) {
            aliases.push(util::validate_domain(a)?);
        }
    }
    let meta = SiteMeta {
        username: username.clone(),
        domain: domain.clone(),
        docroot: docroot.clone(),
        home: state
            .config
            .home_root
            .join(&username)
            .to_string_lossy()
            .to_string(),
        kind: kind.clone(),
        php_version: php_version.clone(),
        proxy_target,
        redirect_to,
        redirect_code: params
            .get("redirect_code")
            .and_then(|v| v.as_u64())
            .map(|v| v as u16),
        force_https: params
            .get("force_https")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        aliases,
        ssl: ssl_cert(&domain).exists(),
        index_files: Vec::new(),
        php_ini: BTreeMap::new(),
        created_at: util::iso_now(),
    };
    tokio::fs::create_dir_all(&docroot)
        .await
        .map_err(util::friendly_io)?;
    let (uid, gid) = util::uid_gid(&username)?;
    let web_gid = util::group_gid("www-data").unwrap_or(gid);
    util::set_owner(Path::new(&docroot), uid, web_gid)?;
    {
        use std::os::unix::fs::PermissionsExt;
        let _ =
            std::fs::set_permissions(Path::new(&docroot), std::fs::Permissions::from_mode(0o750));
    }
    let index = Path::new(&docroot).join("index.html");
    if !index.exists() && !Path::new(&docroot).join("index.php").exists() {
        let html = format!(
            "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>{domain}</title></head><body style=\"font-family:system-ui;display:grid;place-items:center;height:100vh;margin:0;background:#0f1115;color:#e8ecf4\"><main style=\"text-align:center\"><h1 style=\"font-weight:600\">{domain}</h1><p style=\"color:#8b95a7\">This site is hosted on BPanel.</p></main></body></html>"
        );
        util::write_atomic(&index, html.as_bytes(), 0o644).await?;
        util::set_owner(&index, uid, web_gid)?;
    }
    let logs = format!("{}/logs", meta.username_home());
    util::ensure_dir_owned(Path::new(&logs), uid, gid, 0o750).await?;
    if !ols_mode(state) {
        let extra_dir = PathBuf::from(EXTRA_ROOT).join(&domain);
        tokio::fs::create_dir_all(extra_dir.join("__bpanel"))
            .await
            .map_err(util::friendly_io)?;
        let extra_file = extra_dir.join("bpanel.conf");
        if !extra_file.exists() {
            util::write_atomic(&extra_file, b"# BPanel site extras\n", 0o644).await?;
        }
        if let Some(version) = &php_version {
            if kind == "php" {
                tokio::fs::create_dir_all(PHP_RUN_DIR).await.ok();
                ensure_php_pool(state, &meta, version).await?;
            }
        }
    }
    tokio::fs::create_dir_all(site_dir(state)).await?;
    if ols_mode(state) {
        util::write_atomic(
            &meta_path(state, &domain),
            serde_json::to_vec_pretty(&meta).unwrap(),
            0o600,
        )
        .await?;
        write_vhost(state, &meta).await?;
        let _ = tokio::fs::remove_file(suspended_marker(state, &domain)).await;
        return Ok(
            json!({ "domain": domain, "docroot": docroot, "kind": kind, "php_version": php_version, "ssl": meta.ssl, "vhost": format!("{OLS_VHOSTS}/{domain}/vhconf.conf") }),
        );
    }
    write_vhost(state, &meta).await?;
    util::write_atomic(
        &meta_path(state, &domain),
        serde_json::to_vec_pretty(&meta).unwrap(),
        0o600,
    )
    .await?;
    let _ = tokio::fs::remove_file(suspended_marker(state, &domain)).await;
    Ok(
        json!({ "domain": domain, "docroot": docroot, "kind": kind, "php_version": php_version, "ssl": meta.ssl, "vhost": format!("{AVAILABLE}/{domain}.conf") }),
    )
}

pub async fn delete(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let domain = util::validate_domain(&util::str_param(&params, "domain")?)?;
    if ols_mode(state) {
        let _ = tokio::fs::remove_file(meta_path(state, &domain)).await;
        let _ = tokio::fs::remove_file(suspended_marker(state, &domain)).await;
        let result = crate::ops::ols::delete(state, &domain).await;
        if ols_proxy(state) {
            let _ = tokio::fs::remove_file(Path::new(ENABLED).join(format!("{domain}.conf"))).await;
            let _ =
                tokio::fs::remove_file(Path::new(AVAILABLE).join(format!("{domain}.conf"))).await;
            let _ = tokio::fs::remove_file(
                Path::new("/etc/nginx/conf.d").join(format!("bpanel-suspended-{domain}.conf")),
            )
            .await;
            if let Ok(test) = util::run("nginx", ["-t"]).await {
                if test.status.success() {
                    reload_nginx().await?;
                }
            }
        }
        return result;
    }
    let _ = tokio::fs::remove_file(Path::new(ENABLED).join(format!("{domain}.conf"))).await;
    let _ = tokio::fs::remove_file(Path::new(AVAILABLE).join(format!("{domain}.conf"))).await;
    let _ = tokio::fs::remove_file(meta_path(state, &domain)).await;
    let _ = tokio::fs::remove_file(suspended_marker(state, &domain)).await;
    let test = util::run("nginx", ["-t"]).await;
    if let Ok(out) = test {
        if out.status.success() {
            reload_nginx().await?;
        }
    }
    Ok(json!({ "deleted": true, "domain": domain }))
}

pub async fn suspend(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let domain = util::validate_domain(&util::str_param(&params, "domain")?)?;
    if ols_mode(state) {
        let result = crate::ops::ols::suspend(state, &domain).await?;
        if !ols_proxy(state) {
            return Ok(result);
        }
        // The nginx edge must also stop routing the suspended host.
    }
    require_nginx()?;
    let enabled = Path::new(ENABLED).join(format!("{domain}.conf"));
    if !enabled.exists() && !meta_path(state, &domain).exists() {
        return Err(AgentError::not_found("Site not found"));
    }
    let _ = tokio::fs::remove_file(&enabled).await;
    tokio::fs::create_dir_all(state.config.state_dir.join("suspended-sites"))
        .await
        .ok();
    tokio::fs::write(suspended_marker(state, &domain), b"suspended")
        .await
        .map_err(util::friendly_io)?;
    let block = Path::new("/etc/nginx/conf.d").join(format!("bpanel-suspended-{domain}.conf"));
    let cert = ssl_cert(&domain);
    let key = ssl_key(&domain);
    let mut conf = format!(
        "server {{\n  listen 80;\n  listen [::]:80;\n  server_name {domain} www.{domain};\n  return 403;\n}}\n"
    );
    if cert.exists() && key.exists() {
        conf.push_str(&format!(
            "server {{\n  listen 443 ssl;\n  listen [::]:443 ssl;\n  server_name {domain} www.{domain};\n  ssl_certificate {};\n  ssl_certificate_key {};\n  ssl_protocols TLSv1.2 TLSv1.3;\n  return 403;\n}}\n",
            cert.display(),
            key.display()
        ));
    }
    let _ = tokio::fs::create_dir_all("/etc/nginx/conf.d").await;
    util::write_atomic(&block, conf.as_bytes(), 0o644).await?;
    let test = util::run("nginx", ["-t"]).await?;
    if !test.status.success() {
        let _ = tokio::fs::remove_file(&block).await;
        return Err(AgentError::internal(
            "nginx configuration test failed while suspending the site",
        ));
    }
    reload_nginx().await?;
    Ok(json!({ "suspended": true, "domain": domain }))
}

pub async fn unsuspend(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let domain = util::validate_domain(&util::str_param(&params, "domain")?)?;
    if ols_mode(state) {
        let result = crate::ops::ols::unsuspend(state, &domain).await?;
        if !ols_proxy(state) {
            return Ok(result);
        }
        // Restore the nginx edge vhost after OLS has re-enabled the site.
    }
    let block = Path::new("/etc/nginx/conf.d").join(format!("bpanel-suspended-{domain}.conf"));
    let _ = tokio::fs::remove_file(&block).await;
    let avail = Path::new(AVAILABLE).join(format!("{domain}.conf"));
    let enabled = Path::new(ENABLED).join(format!("{domain}.conf"));
    if avail.exists() && !enabled.exists() {
        std::os::unix::fs::symlink(&avail, &enabled)
            .map_err(|e| AgentError::internal(format!("could not enable site: {e}")))?;
    }
    let _ = tokio::fs::remove_file(suspended_marker(state, &domain)).await;
    let test = util::run("nginx", ["-t"]).await?;
    if !test.status.success() {
        return Err(AgentError::internal(
            "nginx configuration test failed while unsuspending the site",
        ));
    }
    reload_nginx().await?;
    Ok(json!({ "suspended": false, "domain": domain }))
}

#[derive(Debug, Default, Deserialize, Serialize)]
pub struct ExtrasConfig {
    #[serde(default)]
    pub redirects: Vec<RedirectRule>,
    #[serde(default)]
    pub privacy: Vec<PrivacyRule>,
    #[serde(default)]
    pub errors: BTreeMap<String, String>,
    #[serde(default)]
    pub mime_types: Vec<MimeRule>,
    #[serde(default)]
    pub hotlink: Option<HotlinkRule>,
    #[serde(default)]
    pub leech: Option<LeechRule>,
    #[serde(default)]
    pub index_files: Vec<String>,
    #[serde(default)]
    pub php_ini: BTreeMap<String, String>,
    #[serde(default)]
    pub force_https: bool,
    #[serde(default)]
    pub access: Option<AccessRule>,
    #[serde(default)]
    pub headers: Vec<HeaderRule>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct AccessRule {
    pub mode: String,
    #[serde(default)]
    pub addresses: Vec<String>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct HeaderRule {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct RedirectRule {
    pub path: String,
    pub target: String,
    #[serde(default = "default_redirect_code")]
    pub code: u16,
}
fn default_redirect_code() -> u16 {
    301
}

#[derive(Debug, Deserialize, Serialize)]
pub struct PrivacyRule {
    pub path: String,
    pub username: String,
    pub hash: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct MimeRule {
    pub ext: String,
    pub mime: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct HotlinkRule {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub extensions: Vec<String>,
    #[serde(default)]
    pub allow_empty_referer: bool,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct LeechRule {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_leech")]
    pub max_connections: u32,
}
fn default_leech() -> u32 {
    20
}

fn safe_path(input: &str) -> AgentResult<String> {
    let path = input.trim();
    if !path.starts_with('/') || path.len() > 200 || path.contains("..") {
        return Err(AgentError::bad_request(
            "invalid_path",
            "Path must be an absolute URL path",
        ));
    }
    if !path
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "/._~%-+".contains(c))
    {
        return Err(AgentError::bad_request(
            "invalid_path",
            "Path contains unsupported characters",
        ));
    }
    Ok(path.to_string())
}

fn safe_index_name(input: &str) -> Option<String> {
    let name = input.trim();
    if name.is_empty()
        || name.len() > 64
        || !name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
    {
        None
    } else {
        Some(name.to_string())
    }
}

fn safe_mime(input: &str) -> Option<String> {
    let mime = input.trim();
    let mut parts = mime.splitn(2, '/');
    let a = parts.next()?;
    let b = parts.next()?;
    if a.is_empty() || b.is_empty() || mime.len() > 120 {
        return None;
    }
    if !mime
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "/.+-".contains(c))
    {
        return None;
    }
    Some(mime.to_string())
}

fn valid_access_address(input: &str) -> bool {
    let value = input.trim();
    if value.is_empty() || value.len() > 64 {
        return false;
    }
    let (ip, prefix) = match value.split_once('/') {
        Some((ip, prefix)) => (ip, Some(prefix)),
        None => (value, None),
    };
    let Ok(ip) = ip.parse::<IpAddr>() else {
        return false;
    };
    let max = if ip.is_ipv4() { 32u8 } else { 128u8 };
    match prefix {
        Some(prefix) => prefix.parse::<u8>().map(|n| n <= max).unwrap_or(false),
        None => true,
    }
}

fn safe_header_name(input: &str) -> bool {
    let name = input.trim();
    !name.is_empty()
        && name.len() <= 64
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        && !matches!(
            name.to_ascii_lowercase().as_str(),
            "connection" | "content-length" | "host" | "transfer-encoding" | "upgrade"
        )
}

fn safe_header_value(input: &str) -> Option<String> {
    if input.len() > 500 || input.chars().any(|c| c.is_control()) {
        return None;
    }
    Some(input.replace('\\', "\\\\").replace('"', "\\\""))
}

pub async fn extras_sync(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    if ols_mode(state) {
        let domain = util::validate_domain(&util::str_param(&params, "domain")?)?;
        let result = crate::ops::ols::extras_sync(state, params).await?;
        if ols_proxy(state) {
            if let Ok(raw) = tokio::fs::read(meta_path(state, &domain)).await {
                if let Ok(meta) = serde_json::from_slice::<SiteMeta>(&raw) {
                    write_nginx_proxy(state, &meta).await?;
                    ensure_nginx_running().await?;
                }
            }
        }
        return Ok(result);
    }
    require_nginx()?;
    let domain = util::validate_domain(&util::str_param(&params, "domain")?)?;
    let cfg_value = params.get("config").cloned().unwrap_or_else(|| json!({}));
    let cfg: ExtrasConfig = serde_json::from_value(cfg_value).map_err(|e| {
        AgentError::bad_request("invalid_config", format!("Invalid site settings: {e}"))
    })?;

    let raw = tokio::fs::read(meta_path(state, &domain))
        .await
        .map_err(|_| AgentError::not_found("Site metadata not found"))?;
    let mut meta: SiteMeta = serde_json::from_slice(&raw)
        .map_err(|_| AgentError::internal("Site metadata is corrupt"))?;

    let extra_dir = PathBuf::from(EXTRA_ROOT).join(&domain);
    tokio::fs::create_dir_all(extra_dir.join("__bpanel"))
        .await
        .map_err(util::friendly_io)?;
    let extra_file = extra_dir.join("bpanel.conf");
    let previous = tokio::fs::read_to_string(&extra_file).await.ok();

    let mut out =
        String::from("# Managed by BPanel — generated site rules. Do not edit by hand.\n");

    if !cfg.redirects.is_empty() {
        out.push_str("\n# Redirects\n");
        for rule in cfg.redirects.iter().take(100) {
            let path = safe_path(&rule.path)?;
            let target = validate_url(&rule.target, true)?;
            let code = if [301u16, 302, 307, 308].contains(&rule.code) {
                rule.code
            } else {
                301
            };
            out.push_str(&format!(
                "location = {path} {{ return {code} {target}; }}\n"
            ));
        }
    }

    let mut written_errors = Vec::new();
    for (code, html) in cfg.errors.iter().take(20) {
        let code_num: u16 = code.parse().map_err(|_| {
            AgentError::bad_request("invalid_error_page", "Error page code must be numeric")
        })?;
        if ![400u16, 401, 403, 404, 405, 410, 429, 500, 502, 503, 504].contains(&code_num) {
            return Err(AgentError::bad_request(
                "invalid_error_page",
                "Unsupported error page code",
            ));
        }
        if html.len() > 131_072 {
            return Err(AgentError::bad_request(
                "invalid_error_page",
                "Error page HTML is too large",
            ));
        }
        let path = extra_dir.join("__bpanel").join(format!("{code_num}.html"));
        util::write_atomic(&path, html.as_bytes(), 0o644).await?;
        written_errors.push(code_num);
    }
    if !written_errors.is_empty() {
        out.push_str("\n# Custom error pages\n");
        for code in &written_errors {
            out.push_str(&format!("error_page {code} /__bpanel/{code}.html;\n"));
        }
        out.push_str(&format!(
            "location ^~ /__bpanel/ {{ internal; root {EXTRA_ROOT}/{domain}; }}\n"
        ));
    }

    if !cfg.privacy.is_empty() {
        out.push_str("\n# Directory privacy\n");
        for (idx, rule) in cfg.privacy.iter().take(50).enumerate() {
            let path = safe_path(&rule.path)?;
            let user = rule.username.trim();
            if user.is_empty()
                || user.len() > 64
                || !user
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
            {
                return Err(AgentError::bad_request(
                    "invalid_privacy_user",
                    "Directory privacy username is invalid",
                ));
            }
            let hash = rule.hash.trim();
            if !hash.starts_with('$')
                || hash.len() > 300
                || hash.chars().any(|c| c.is_control() || c == ':')
            {
                return Err(AgentError::bad_request(
                    "invalid_password_hash",
                    "Directory privacy hash is invalid",
                ));
            }
            let passwd = extra_dir.join(format!("privacy-{idx}.htpasswd"));
            util::write_atomic(&passwd, format!("{user}:{hash}\n").as_bytes(), 0o640).await?;
            let _ = util::set_owner(&passwd, 0, util::group_gid("www-data").unwrap_or(0));
            let loc = if path == "/" {
                "location /".to_string()
            } else {
                format!("location ^~ {}/", path.trim_end_matches('/'))
            };
            out.push_str(&format!(
                "{loc} {{ auth_basic \"Restricted area\"; auth_basic_user_file {}; }}\n",
                passwd.to_string_lossy()
            ));
        }
    }

    if let Some(access) = &cfg.access {
        let allow = match access.mode.as_str() {
            "allow" => true,
            "deny" => false,
            _ => {
                return Err(AgentError::bad_request(
                    "invalid_access_mode",
                    "Access mode must be allow or deny",
                ))
            }
        };
        out.push_str("\n# IP access\n");
        for address in access.addresses.iter().take(100) {
            if !valid_access_address(address) {
                return Err(AgentError::bad_request(
                    "invalid_access_address",
                    format!("Invalid IP address or CIDR: {address}"),
                ));
            }
            out.push_str(&format!(
                "{} {};\n",
                if allow { "allow" } else { "deny" },
                address.trim()
            ));
        }
        out.push_str(if allow { "deny all;\n" } else { "allow all;\n" });
    }

    if !cfg.headers.is_empty() {
        out.push_str("\n# Custom response headers\n");
        for header in cfg.headers.iter().take(30) {
            if !safe_header_name(&header.name) {
                return Err(AgentError::bad_request(
                    "invalid_header",
                    format!("Header name is not allowed: {}", header.name),
                ));
            }
            let value = safe_header_value(&header.value).ok_or_else(|| {
                AgentError::bad_request(
                    "invalid_header",
                    format!("Header value is not allowed for {}", header.name),
                )
            })?;
            out.push_str(&format!(
                "add_header {} \"{}\" always;\n",
                header.name.trim(),
                value
            ));
        }
    }

    if let Some(hotlink) = &cfg.hotlink {
        if hotlink.enabled {
            let mut exts: Vec<String> = hotlink
                .extensions
                .iter()
                .filter_map(|e| safe_index_name(&e.trim_start_matches('.').to_ascii_lowercase()))
                .take(30)
                .collect();
            if exts.is_empty() {
                exts = ["jpg", "jpeg", "png", "gif", "webp", "svg", "mp4", "zip"]
                    .iter()
                    .map(|s| s.to_string())
                    .collect();
            }
            let pattern = exts.join("|");
            out.push_str("\n# Hotlink protection\n");
            out.push_str(&format!(
                "location ~* \\.({pattern})$ {{ valid_referers {none}blocked server_names; if ($invalid_referer) {{ return 403; }} }}\n",
                none = if hotlink.allow_empty_referer { "none " } else { "" }
            ));
        }
    }

    if let Some(leech) = &cfg.leech {
        if leech.enabled {
            let max = leech.max_connections.clamp(1, 1000);
            out.push_str("\n# Leech protection\n");
            out.push_str(&format!("limit_conn bpanel_leech {max};\n"));
            let limits = Path::new("/etc/nginx/conf.d/bpanel-limits.conf");
            if !limits.exists() {
                util::write_atomic(limits, b"# Managed by BPanel\nlimit_conn_zone $binary_remote_addr zone=bpanel_leech:10m;\n", 0o644).await?;
            }
        }
    }

    let mut mime_lines = Vec::new();
    for rule in cfg.mime_types.iter().take(100) {
        let ext = rule.ext.trim().trim_start_matches('.');
        if ext.is_empty()
            || ext.len() > 20
            || !ext
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        {
            return Err(AgentError::bad_request(
                "invalid_mime",
                "MIME extension is invalid",
            ));
        }
        let mime = safe_mime(&rule.mime)
            .ok_or_else(|| AgentError::bad_request("invalid_mime", "MIME type is invalid"))?;
        mime_lines.push(format!("{mime} {ext};"));
    }
    if !mime_lines.is_empty() {
        out.push_str("\n# Custom MIME types\ntypes {\n");
        for line in mime_lines {
            out.push_str(&format!("    {line}\n"));
        }
        out.push_str("}\n");
    }

    if cfg.force_https && meta.ssl && ssl_cert(&domain).exists() && ssl_key(&domain).exists() {
        meta.force_https = true;
    } else if !cfg.force_https {
        meta.force_https = false;
    }
    meta.index_files = cfg
        .index_files
        .iter()
        .filter_map(|f| safe_index_name(f))
        .take(20)
        .collect();
    meta.php_ini = cfg
        .php_ini
        .iter()
        .filter(|(k, v)| k.len() <= 64 && v.len() <= 120)
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();

    let pool_changed = meta.kind == "php" && !meta.php_ini.is_empty();
    if pool_changed {
        if let Some(version) = meta.php_version.clone() {
            ensure_php_pool(state, &meta, &version).await?;
        }
    }

    util::write_atomic(&extra_file, out.as_bytes(), 0o644).await?;
    if let Err(err) = write_vhost(state, &meta).await {
        if let Some(old) = previous {
            let _ = util::write_atomic(&extra_file, old.as_bytes(), 0o644).await;
        } else {
            let _ = tokio::fs::remove_file(&extra_file).await;
        }
        let _ = write_vhost(state, &meta).await;
        return Err(err);
    }
    util::write_atomic(
        &meta_path(state, &domain),
        serde_json::to_vec_pretty(&meta).unwrap(),
        0o600,
    )
    .await?;
    Ok(json!({
        "domain": domain,
        "redirects": cfg.redirects.len(),
        "privacy": cfg.privacy.len(),
        "error_pages": written_errors,
        "force_https": meta.force_https,
    }))
}

pub async fn php_version(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let domain = util::validate_domain(&util::str_param(&params, "domain")?)?;
    let version = util::validate_php_version(&util::str_param(&params, "php_version")?)?;
    let raw = tokio::fs::read(meta_path(state, &domain))
        .await
        .map_err(|_| AgentError::not_found("Site metadata not found"))?;
    let mut meta: SiteMeta = serde_json::from_slice(&raw)
        .map_err(|_| AgentError::internal("Site metadata is corrupt"))?;
    meta.php_version = Some(version.clone());
    meta.kind = "php".into();
    if !ols_mode(state) {
        ensure_php_pool(state, &meta, &version).await?;
    }
    write_vhost(state, &meta).await?;
    util::write_atomic(
        &meta_path(state, &domain),
        serde_json::to_vec_pretty(&meta).unwrap(),
        0o600,
    )
    .await?;
    Ok(json!({ "domain": domain, "php_version": version }))
}

pub async fn list(state: &AppState) -> AgentResult<Value> {
    let dir = site_dir(state);
    let mut items = Vec::new();
    if let Ok(mut rd) = tokio::fs::read_dir(&dir).await {
        while let Ok(Some(entry)) = rd.next_entry().await {
            if entry.path().extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            if let Ok(raw) = tokio::fs::read(entry.path()).await {
                if let Ok(v) = serde_json::from_slice::<Value>(&raw) {
                    items.push(v);
                }
            }
        }
    }
    Ok(json!({ "items": items }))
}

pub async fn ssl_install(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    if !ols_mode(state) {
        require_nginx()?;
    }
    let domain = util::validate_domain(&util::str_param(&params, "domain")?)?;
    let cert = util::str_param(&params, "cert_pem")?;
    let key = util::str_param(&params, "key_pem")?;
    let chain = params
        .get("chain_pem")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if !cert.contains("-----BEGIN CERTIFICATE-----")
        || !key.contains("-----BEGIN")
        || !key.contains("PRIVATE KEY-----")
    {
        return Err(AgentError::bad_request(
            "invalid_certificate",
            "Certificate or private key is not valid PEM",
        ));
    }
    if cert.len() > 100_000 || key.len() > 100_000 || chain.len() > 100_000 {
        return Err(AgentError::bad_request(
            "certificate_too_large",
            "Certificate data is too large",
        ));
    }
    tokio::fs::create_dir_all(SSL_DIR).await?;
    let full_chain = format!("{}\n{}", cert.trim(), chain.trim());
    util::write_atomic(&ssl_cert(&domain), full_chain.as_bytes(), 0o644).await?;
    util::write_atomic(&ssl_key(&domain), key.as_bytes(), 0o600).await?;

    let mut meta = match tokio::fs::read(meta_path(state, &domain)).await {
        Ok(raw) => serde_json::from_slice::<SiteMeta>(&raw).ok(),
        Err(_) => None,
    };
    if let Some(m) = meta.as_mut() {
        m.ssl = true;
        m.force_https = params
            .get("force_https")
            .and_then(|v| v.as_bool())
            .unwrap_or(true);
        write_vhost(state, m).await?;
        util::write_atomic(
            &meta_path(state, &domain),
            serde_json::to_vec_pretty(m).unwrap(),
            0o600,
        )
        .await?;
    }
    Ok(
        json!({ "installed": true, "domain": domain, "cert": ssl_cert(&domain), "key": ssl_key(&domain) }),
    )
}

pub async fn ssl_selfsigned(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    if !ols_mode(state) {
        require_nginx()?;
    }
    let domain = util::validate_domain(&util::str_param(&params, "domain")?)?;
    tokio::fs::create_dir_all(SSL_DIR).await?;
    let cert = ssl_cert(&domain);
    let key = ssl_key(&domain);
    let subj = format!("/CN={domain}");
    let san = format!("subjectAltName=DNS:{domain},DNS:www.{domain}");
    let out = util::run(
        "openssl",
        [
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-days",
            "365",
            "-keyout",
            key.to_string_lossy().as_ref(),
            "-out",
            cert.to_string_lossy().as_ref(),
            "-subj",
            subj.as_str(),
            "-addext",
            san.as_str(),
        ],
    )
    .await?;
    if !out.status.success() {
        return Err(AgentError::internal(format!(
            "openssl failed: {}",
            util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 500)
        )));
    }
    let mut meta = match tokio::fs::read(meta_path(state, &domain)).await {
        Ok(raw) => serde_json::from_slice::<SiteMeta>(&raw).ok(),
        Err(_) => None,
    };
    if let Some(m) = meta.as_mut() {
        m.ssl = true;
        write_vhost(state, m).await?;
        util::write_atomic(
            &meta_path(state, &domain),
            serde_json::to_vec_pretty(m).unwrap(),
            0o600,
        )
        .await?;
    }
    Ok(json!({ "created": true, "domain": domain, "self_signed": true, "expires_in_days": 365 }))
}

pub async fn ssl_status(state: &AppState, params: Value) -> AgentResult<Value> {
    let domain = util::validate_domain(&util::str_param(&params, "domain")?)?;
    let cert = ssl_cert(&domain);
    if !cert.exists() {
        return Ok(json!({ "domain": domain, "present": false }));
    }
    let _ = state;
    let out = util::run(
        "openssl",
        [
            "x509",
            "-in",
            cert.to_string_lossy().as_ref(),
            "-noout",
            "-subject",
            "-issuer",
            "-enddate",
            "-serial",
        ],
    )
    .await?;
    Ok(
        json!({ "domain": domain, "present": true, "details": String::from_utf8_lossy(&out.stdout) }),
    )
}

pub async fn ssl_issue(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    if !util::command_exists("certbot") {
        return Err(AgentError::unsupported(
            "certbot is not installed on this node",
        ));
    }
    let domain = util::validate_domain(&util::str_param(&params, "domain")?)?;
    let docroot = util::str_param(&params, "docroot")?;
    let email = util::str_param(&params, "email")?;
    if !email.contains('@') {
        return Err(AgentError::bad_request(
            "invalid_email",
            "A valid email is required",
        ));
    }
    let www = format!("www.{domain}");
    let out = util::run(
        "certbot",
        [
            "certonly",
            "--webroot",
            "-w",
            docroot.as_str(),
            "-d",
            domain.as_str(),
            "-d",
            www.as_str(),
            "--non-interactive",
            "--agree-tos",
            "--email",
            email.as_str(),
            "--keep-until-expiring",
        ],
    )
    .await?;
    if !out.status.success() {
        return Err(AgentError::internal(format!(
            "certbot failed: {}",
            util::truncate(
                &format!(
                    "{}{}",
                    String::from_utf8_lossy(&out.stdout),
                    String::from_utf8_lossy(&out.stderr)
                ),
                900
            )
        )));
    }
    let live = format!("/etc/letsencrypt/live/{domain}");
    let cert = tokio::fs::read_to_string(format!("{live}/fullchain.pem"))
        .await
        .map_err(|_| AgentError::internal("Certificate files were not produced"))?;
    let key = tokio::fs::read_to_string(format!("{live}/privkey.pem"))
        .await
        .map_err(|_| AgentError::internal("Private key was not produced"))?;
    ssl_install(
        state,
        json!({ "domain": domain, "cert_pem": cert, "key_pem": key, "force_https": true }),
    )
    .await?;
    Ok(json!({ "issued": true, "domain": domain, "source": "letsencrypt" }))
}

#[cfg(test)]
mod htaccess_tests {
    use super::validate_htaccess;

    #[test]
    fn allows_safe_rewrite_rules() {
        assert!(validate_htaccess(
            "RewriteEngine On\nRewriteCond %{REQUEST_FILENAME} !-f\nRewriteRule ^ index.php [L]\n"
        )
        .is_ok());
        assert!(
            validate_htaccess("<IfModule mod_rewrite.c>\nRewriteEngine On\n</IfModule>\n").is_ok()
        );
        assert!(validate_htaccess("Options -Indexes\nHeader set X-Test ok\n").is_ok());
    }

    #[test]
    fn rejects_php_and_server_directives() {
        for content in [
            "php_value auto_prepend_file /etc/passwd\n",
            "AddHandler application/x-httpd-php .php\n",
            "SetHandler application/x-httpd-php\n",
            "LoadModule rewrite_module modules/mod_rewrite.so\n",
            "AuthType Basic\n",
            "<Directory /etc>\n</Directory>\n",
        ] {
            assert!(
                validate_htaccess(content).is_err(),
                "expected rejection: {content}"
            );
        }
    }

    #[test]
    fn rejects_proxy_rewrite_flags() {
        assert!(
            validate_htaccess("RewriteEngine On\nRewriteRule ^x$ http://127.0.0.1:7000 [P]\n")
                .is_err()
        );
        assert!(validate_htaccess("RewriteEngine On\nRewriteRule ^x$ /y [E=SECRET:1]\n").is_err());
    }
}
