//! OpenLiteSpeed site backend.
//!
//! BPanel keeps all site metadata in one JSON file per domain. This module
//! turns that metadata into native OLS virtual hosts and one generated
//! listener include. It deliberately only writes configuration below
//! `/usr/local/lsws/conf/bpanel`; the stock OLS files stay untouched except
//! for one include line and the server user.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{AgentError, AgentResult};
use crate::ops::sites::ExtrasConfig;
use crate::util;
use crate::AppState;

const OLS_ROOT: &str = "/usr/local/lsws";
const OLS_CONF: &str = "/usr/local/lsws/conf";
const OLS_VHOSTS: &str = "/usr/local/lsws/conf/vhosts";
const OLS_GENERATED: &str = "/usr/local/lsws/conf/bpanel/generated.conf";
const OLS_INCLUDE: &str = "include /usr/local/lsws/conf/bpanel/*.conf";
const OLS_EXTRA_ROOT: &str = "/var/lib/bpanel/ols-extras";
const OLS_SSH_DIR: &str = "/etc/bpanel/ssl";

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
struct OlsMeta {
    #[serde(default)]
    username: String,
    #[serde(default)]
    domain: String,
    #[serde(default)]
    docroot: String,
    #[serde(default)]
    home: String,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    php_version: Option<String>,
    #[serde(default)]
    proxy_target: Option<String>,
    #[serde(default)]
    redirect_to: Option<String>,
    #[serde(default)]
    redirect_code: Option<u16>,
    #[serde(default)]
    force_https: bool,
    #[serde(default)]
    aliases: Vec<String>,
    #[serde(default)]
    ssl: bool,
    #[serde(default)]
    index_files: Vec<String>,
    #[serde(default)]
    php_ini: BTreeMap<String, String>,
    #[serde(default)]
    created_at: String,
}

fn proxy_mode(state: &AppState) -> bool {
    matches!(
        state.config.web_server.to_ascii_lowercase().as_str(),
        "nginx-ols" | "hybrid" | "ols-proxy"
    )
}

fn require_ols() -> AgentResult<()> {
    if !util::command_exists("lswsctrl") && !Path::new("/usr/local/lsws/bin/lswsctrl").exists() {
        return Err(AgentError::unsupported(
            "OpenLiteSpeed is not installed on this node",
        ));
    }
    Ok(())
}

async fn restart() -> AgentResult<()> {
    let out = util::run("systemctl", ["restart", "lshttpd"]).await?;
    if !out.status.success() {
        return Err(AgentError::internal(format!(
            "OpenLiteSpeed could not restart: {}",
            util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 700)
        )));
    }
    Ok(())
}

/// Reload the generated OLS configuration without dropping in-flight
/// requests. Falls back to a restart if this build has no reload support.
pub async fn reload(_state: &AppState) -> AgentResult<()> {
    let out = util::run("/usr/local/lsws/bin/lswsctrl", ["reload"]).await;
    if let Ok(out) = out {
        if out.status.success() {
            return Ok(());
        }
    }
    restart().await
}

fn site_dir(state: &AppState) -> PathBuf {
    state.config.state_dir.join("sites")
}

fn meta_path(state: &AppState, domain: &str) -> PathBuf {
    site_dir(state).join(format!("{domain}.json"))
}

fn vhost_name(domain: &str) -> String {
    format!("site_{}", domain.replace(['.', '-'], "_"))
}

fn vhost_dir(domain: &str) -> PathBuf {
    PathBuf::from(OLS_VHOSTS).join(domain)
}

fn site_cert(domain: &str) -> PathBuf {
    PathBuf::from(OLS_SSH_DIR).join(format!("{domain}.crt"))
}

fn site_key(domain: &str) -> PathBuf {
    PathBuf::from(OLS_SSH_DIR).join(format!("{domain}.key"))
}

fn panel_domain(state: &AppState) -> Option<String> {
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
        Some(host)
    }
}

fn safe_php_value(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 120
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || " ._-+:/&|~*".contains(c))
}

fn php_ini_lines(meta: &OlsMeta) -> String {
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
        "session.cookie_samesite",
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
    values.insert("session.cookie_httponly".into(), "1".into());
    values.insert("session.cookie_samesite".into(), "Lax".into());
    for (key, value) in &meta.php_ini {
        if ALLOWED.contains(&key.as_str()) && safe_php_value(value) {
            values.insert(key.clone(), value.clone());
        }
    }
    values
        .into_iter()
        .map(|(key, value)| format!("  php_admin_value {key} \"{value}\"\n"))
        .collect()
}

fn htaccess_exists(meta: &OlsMeta) -> bool {
    !meta.docroot.is_empty()
        && Path::new(&meta.docroot).join(".htaccess").is_file()
        && std::fs::metadata(Path::new(&meta.docroot).join(".htaccess"))
            .map(|m| m.len() > 0)
            .unwrap_or(false)
}

fn proxy_backend(target: &str) -> Option<(String, bool)> {
    let (scheme, rest) = target.split_once("://")?;
    let secure = match scheme.to_ascii_lowercase().as_str() {
        "http" => false,
        "https" => true,
        _ => return None,
    };
    let authority = rest.split('/').next()?.trim();
    if authority.is_empty()
        || !authority
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || ".-_:[]".contains(c))
    {
        return None;
    }
    let address = if authority.contains(':') {
        authority.to_string()
    } else {
        format!("{authority}:{}", if secure { 443 } else { 80 })
    };
    Some((address, secure))
}

fn index_line(meta: &OlsMeta) -> String {
    let mut files = meta
        .index_files
        .iter()
        .filter(|name| {
            !name.is_empty()
                && name.len() <= 64
                && name
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
        })
        .cloned()
        .collect::<Vec<_>>();
    if files.is_empty() {
        files = vec!["index.php".into(), "index.html".into(), "index.htm".into()];
    }
    files.join(", ")
}

/// Split the compiler's rewrite block from the rest of the rendered fragment.
///
/// The compiler owns the rule text; the vhost owns the block so panel rules
/// (force-HTTPS, redirects, front controller) can run in a single ordered rule
/// list instead of two competing rewrite engines.
fn take_rewrite_rules(fragment: &str) -> (String, String) {
    let Some(start) = fragment.find("rewrite {") else {
        return (String::new(), fragment.to_string());
    };
    let Some(marker) = fragment[start..].find("rules <<<END_BPANEL_RULES") else {
        return (String::new(), fragment.to_string());
    };
    let body_start = start + marker + "rules <<<END_BPANEL_RULES".len();
    let Some(end) = fragment[body_start..].find("END_BPANEL_RULES") else {
        return (String::new(), fragment.to_string());
    };
    let body_end = body_start + end;
    let rules = fragment[body_start..body_end]
        .trim_matches('\n')
        .to_string();
    let after = &fragment[body_end + "END_BPANEL_RULES".len()..];
    let Some(close) = after.find('}') else {
        return (String::new(), fragment.to_string());
    };
    let rest = format!("{}{}", &fragment[..start], &after[close + 1..]);
    (rules, rest)
}

fn vhost_config(meta: &OlsMeta, extras: Option<&ExtrasConfig>, htaccess: &str) -> String {
    let home = if meta.home.is_empty() {
        format!("/home/{}", meta.username)
    } else {
        meta.home.clone()
    };
    let (htaccess_rules, htaccess_rest) = take_rewrite_rules(htaccess);
    let mut out = format!(
        "# Managed by BPanel — OpenLiteSpeed vhost for {domain}\n\
docRoot                   {docroot}\n\
vhDomain                  {domain}\n\
vhAliases                 {aliases}\n\
enableGzip                1\n\
errorlog {home}/logs/{domain}.ols.error.log {{\n  useServer               0\n  logLevel                ERROR\n  rollingSize            10M\n}}\n\
accesslog {home}/logs/{domain}.ols.access.log {{\n  useServer               0\n  logFormat              %h %l %u %t \\\"%r\\\" %>s %b\n  keepDays                30\n  compressArchive         0\n}}\n",
        domain = meta.domain,
        docroot = meta.docroot,
        aliases = meta.aliases.join(", "),
        home = home,
    );
    if !htaccess_rest.contains("index {") {
        out.push_str(&format!(
            "index {{\n  useServer               0\n  indexFiles              {}\n}}\n",
            index_line(meta)
        ));
    }

    if meta.kind == "proxy" {
        if let Some(target) = &meta.proxy_target {
            if let Some((address, secure)) = proxy_backend(target) {
                out.push_str(&format!(
                    "\nextprocessor bpanel_app {{\n  type proxy\n  address {address}\n  maxConns 100\n  initTimeout 60\n  retryTimeout 0\n  persistConn 1\n  respBuffer 0\n{secure_line}}}\n",
                    secure_line = if secure { "  secure 1\n" } else { "" }
                ));
            }
        }
    }

    if meta.kind == "php" {
        if let Some(version) = &meta.php_version {
            let name = format!("lsphp_{}", meta.username);
            let version_path = version.replace(['.', '-'], "");
            out.push_str(&format!(
                "\nextprocessor {name} {{\n\
  type                    lsapi\n\
  address                 uds://tmp/lshttpd/{name}.sock\n\
  maxConns                10\n\
  env                     PHP_LSAPI_CHILDREN=10\n\
  initTimeout             60\n\
  retryTimeout            0\n\
  persistConn             1\n\
  respBuffer              0\n\
  autoStart               1\n\
  path                    /usr/local/lsws/lsphp{version_path}/bin/lsphp\n\
  backlog                 100\n\
  instances               1\n\
}}\n\
scriptHandler {{\n  add                     lsapi:{name} php\n}}\n",
                name = name,
                version_path = version_path
            ));
            out.push_str("phpIniOverride {\n");
            out.push_str(&format!(
                "  php_admin_value open_basedir \"{home}:/tmp:/usr/share/php\"\n\
  php_admin_value upload_tmp_dir \"{home}/tmp\"\n\
  php_admin_value sys_temp_dir \"{home}/tmp\"\n\
  php_admin_value session.save_path \"{home}/tmp\"\n",
                home = if meta.home.is_empty() {
                    format!("/home/{}", meta.username)
                } else {
                    meta.home.clone()
                }
            ));
            out.push_str(&php_ini_lines(meta));
            out.push_str("}\n");
        }
    }

    let mut rules = String::new();
    if meta.force_https && meta.ssl && site_cert(&meta.domain).exists() {
        rules.push_str("RewriteCond %{HTTPS} !=on\nRewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [R=301,L]\n");
    }
    if meta.kind == "php" && !htaccess_exists(meta) {
        rules.push_str("RewriteCond %{REQUEST_FILENAME} !-f\nRewriteCond %{REQUEST_FILENAME} !-d\nRewriteRule ^ index.php [L]\n");
    }
    if meta.kind == "redirect" {
        if let Some(target) = &meta.redirect_to {
            let code = meta.redirect_code.unwrap_or(301);
            rules.push_str(&format!("RewriteRule ^ {target} [R={code},L]\n"));
        }
    }
    if let Some(extras) = extras {
        for rule in extras.redirects.iter().take(100) {
            let code = if [301u16, 302, 307, 308].contains(&rule.code) {
                rule.code
            } else {
                301
            };
            rules.push_str(&format!(
                "RewriteRule ^{} {} [R={},L]\n",
                regex_escape_path(&rule.path),
                rule.target,
                code
            ));
        }
    }

    let mut all_rules = String::new();
    if !rules.trim().is_empty() || !htaccess_rules.trim().is_empty() {
        all_rules.push_str("RewriteEngine On\n");
        for line in rules.lines().chain(htaccess_rules.lines()) {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("RewriteEngine On") {
                continue;
            }
            all_rules.push_str(trimmed);
            all_rules.push('\n');
        }
    }
    if !all_rules.is_empty() {
        out.push_str("\nrewrite {\n  enable 1\n  autoLoadHtaccess 0\n  rules <<<END_rules\n");
        for line in all_rules.lines() {
            out.push_str(&format!("      {line}\n"));
        }
        out.push_str("END_rules\n}\n");
    } else {
        out.push_str("\nrewrite {\n  enable 1\n  autoLoadHtaccess 0\n}\n");
    }

    let proxy_app = meta.kind == "proxy"
        && meta
            .proxy_target
            .as_deref()
            .and_then(proxy_backend)
            .is_some();
    let mut extras_lines = String::new();
    if let Some(extras) = extras {
        if let Some(access) = &extras.access {
            let allow = access.mode == "allow";
            extras_lines.push_str("  accessControl {\n");
            for address in access.addresses.iter().take(100) {
                if valid_access_address(address) {
                    extras_lines.push_str(&format!(
                        "    {} {}\n",
                        if allow { "allow" } else { "deny" },
                        address.trim()
                    ));
                }
            }
            extras_lines.push_str(if allow {
                "    deny all\n"
            } else {
                "    allow all\n"
            });
            extras_lines.push_str("  }\n");
        }
        if !extras.headers.is_empty() {
            extras_lines.push_str("  extraHeaders <<<END_extraHeaders\n");
            for header in extras.headers.iter().take(30) {
                if safe_header_name(&header.name) && !header.value.contains(['\r', '\n', '\0']) {
                    extras_lines.push_str(&format!(
                        "    {}: {}\n",
                        header.name.trim(),
                        header.value
                    ));
                }
            }
            extras_lines.push_str("  END_extraHeaders\n");
        }
    }

    let root_marker = "context / {\n  allowBrowse 1\n  location $DOC_ROOT/\n";
    let mut rendered_rest = htaccess_rest;
    if !proxy_app && rendered_rest.contains(root_marker) {
        // The compiled plan already owns the document-root context; merge the
        // panel's access/header settings into it instead of emitting a
        // duplicate context that OLS would resolve unpredictably.
        if !extras_lines.is_empty() {
            if let Some(position) = rendered_rest.find(root_marker) {
                let insert = position + root_marker.len();
                rendered_rest.insert_str(insert, &extras_lines);
            }
        }
        out.push_str(&rendered_rest);
    } else {
        let mut context = if proxy_app {
            String::from(
                "context / {\n  type proxy\n  handler bpanel_app\n  addDefaultCharset off\n",
            )
        } else {
            String::from("context / {\n  allowBrowse 1\n  location $DOC_ROOT/\n")
        };
        context.push_str(&extras_lines);
        context.push_str("}\n");
        out.push_str(&context);
        out.push_str(&rendered_rest);
    }

    if meta.ssl && site_cert(&meta.domain).exists() && site_key(&meta.domain).exists() {
        out.push_str(&format!(
            "\nvhssl {{\n  keyFile {}\n  certFile {}\n  certChain 1\n}}\n",
            site_key(&meta.domain).to_string_lossy(),
            site_cert(&meta.domain).to_string_lossy()
        ));
    }
    out
}

fn regex_escape_path(path: &str) -> String {
    path.chars()
        .map(|ch| match ch {
            '.' | '+' | '?' | '(' | ')' | '[' | ']' | '{' | '}' | '^' | '$' | '|' | '\\' => {
                format!("\\{ch}")
            }
            _ => ch.to_string(),
        })
        .collect()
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
    let Ok(ip) = ip.parse::<std::net::IpAddr>() else {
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

async fn extras_for(state: &AppState, domain: &str) -> Option<ExtrasConfig> {
    let path = PathBuf::from(OLS_EXTRA_ROOT).join(format!("{domain}.json"));
    let raw = tokio::fs::read(path).await.ok()?;
    serde_json::from_slice(&raw).ok()
}

async fn read_meta(state: &AppState, domain: &str) -> AgentResult<OlsMeta> {
    let raw = tokio::fs::read(meta_path(state, domain))
        .await
        .map_err(|_| AgentError::not_found("Site metadata not found"))?;
    serde_json::from_slice(&raw).map_err(|_| AgentError::internal("Site metadata is corrupt"))
}

async fn site_metas(state: &AppState) -> AgentResult<Vec<OlsMeta>> {
    let mut out = Vec::new();
    let mut rd = match tokio::fs::read_dir(site_dir(state)).await {
        Ok(rd) => rd,
        Err(_) => return Ok(out),
    };
    while let Ok(Some(entry)) = rd.next_entry().await {
        if entry.path().extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        if let Ok(raw) = tokio::fs::read(entry.path()).await {
            if let Ok(meta) = serde_json::from_slice::<OlsMeta>(&raw) {
                if !meta.domain.is_empty() {
                    out.push(meta);
                }
            }
        }
    }
    out.sort_by(|a, b| a.domain.cmp(&b.domain));
    Ok(out)
}

async fn write_panel(state: &AppState) -> AgentResult<Option<String>> {
    let Some(domain) = panel_domain(state) else {
        return Ok(None);
    };
    let dir = PathBuf::from(OLS_VHOSTS).join("panel");
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(util::friendly_io)?;
    let cert = PathBuf::from(format!("/etc/letsencrypt/live/{domain}/fullchain.pem"));
    let key = PathBuf::from(format!("/etc/letsencrypt/live/{domain}/privkey.pem"));
    let mut conf = format!(
        "# Managed by BPanel — panel reverse proxy\ndocRoot /opt/bpanel/apps/web/dist\nvhDomain {domain}\nvhAliases www.{domain}\nenableGzip 1\nextprocessor bpanel_api {{\n  type proxy\n  address 127.0.0.1:7000\n  maxConns 100\n  initTimeout 60\n  retryTimeout 0\n  persistConn 1\n  respBuffer 0\n}}\ncontext /.well-known/ {{\n  location /var/www/html/.well-known/\n  allowBrowse 1\n}}\ncontext / {{\n  type proxy\n  handler bpanel_api\n  addDefaultCharset off\n}}\n"
    );
    if cert.exists() && key.exists() {
        conf.push_str(&format!(
            "vhssl {{\n  keyFile {}\n  certFile {}\n  certChain 1\n}}\n",
            key.display(),
            cert.display()
        ));
    }
    util::write_atomic(&dir.join("vhconf.conf"), conf.as_bytes(), 0o644).await?;
    Ok(Some(domain))
}

async fn ensure_main_include() -> AgentResult<()> {
    let path = PathBuf::from(OLS_CONF).join("httpd_config.conf");
    let current = tokio::fs::read_to_string(&path)
        .await
        .map_err(|_| AgentError::internal("OpenLiteSpeed main configuration is missing"))?;
    if current.contains(OLS_INCLUDE) {
        return Ok(());
    }
    let updated = format!("{current}\n\n# Managed by BPanel\n{OLS_INCLUDE}\n");
    util::write_atomic(&path, updated.as_bytes(), 0o640).await?;
    Ok(())
}

async fn write_global(state: &AppState) -> AgentResult<()> {
    let metas = site_metas(state).await?;
    let panel = if proxy_mode(state) {
        None
    } else {
        write_panel(state).await?
    };
    let mut generated =
        String::from("# Managed by BPanel — generated OpenLiteSpeed listeners and vhosts\n");
    let mut http_maps = String::new();
    let mut https_maps = String::new();

    if let Some(panel) = &panel {
        generated.push_str(&format!(
            "virtualHost panel {{\n  vhRoot /usr/local/lsws/conf/vhosts/panel/\n  configFile conf/vhosts/panel/vhconf.conf\n  allowSymbolLink 1\n  enableScript 0\n  restrained 1\n}}\n"
        ));
        http_maps.push_str(&format!("  map panel {panel}\n"));
        if Path::new(&format!("/etc/letsencrypt/live/{panel}/fullchain.pem")).exists() {
            https_maps.push_str(&format!("  map panel {panel},www.{panel}\n"));
        }
    }

    for meta in &metas {
        let dir = vhost_dir(&meta.domain);
        tokio::fs::create_dir_all(&dir)
            .await
            .map_err(util::friendly_io)?;
        let extras = extras_for(state, &meta.domain).await;
        let htaccess = crate::ops::htaccess_apply::stored_fragment(&meta.domain).await;
        util::write_atomic(
            &dir.join("vhconf.conf"),
            vhost_config(meta, extras.as_ref(), &htaccess).as_bytes(),
            0o644,
        )
        .await?;
        let suspended = state
            .config
            .state_dir
            .join("suspended-sites")
            .join(&meta.domain)
            .exists();
        if suspended {
            continue;
        }
        let name = vhost_name(&meta.domain);
        generated.push_str(&format!(
            "virtualHost {name} {{\n  vhRoot {dir}\n  configFile conf/vhosts/{domain}/vhconf.conf\n  allowSymbolLink 0\n  enableScript 1\n  restrained 1\n  setUIDMode 2\n}}\n",
            name = name,
            dir = dir.display(),
            domain = meta.domain
        ));
        let mut names = vec![meta.domain.clone()];
        names.extend(meta.aliases.iter().cloned());
        http_maps.push_str(&format!("  map {name} {}\n", names.join(", ")));
        if meta.ssl && site_cert(&meta.domain).exists() && site_key(&meta.domain).exists() {
            https_maps.push_str(&format!("  map {name} {}\n", names.join(", ")));
        }
    }

    let default_cert = Path::new(OLS_SSH_DIR).join("default.crt");
    let default_key = Path::new(OLS_SSH_DIR).join("default.key");
    if !default_cert.exists() || !default_key.exists() {
        return Err(AgentError::internal(
            "The default OpenLiteSpeed TLS certificate is missing",
        ));
    }
    let (bind, http_port, https_port) = if proxy_mode(state) {
        (
            "127.0.0.1",
            state.config.backend_http_port,
            state.config.backend_https_port,
        )
    } else {
        ("*", state.config.web_http_port, state.config.web_https_port)
    };
    generated.push_str(&format!(
        "\nlistener BPanelHTTP {{\n  address {bind}:{http_port}\n  secure 0\n{http_maps}}}\n\nlistener BPanelHTTPS {{\n  address {bind}:{https_port}\n  secure 1\n  keyFile {}\n  certFile {}\n  certChain 1\n{https_maps}}}\n",
        default_key.display(),
        default_cert.display(),
        bind = bind,
        http_port = http_port,
        https_port = https_port
    ));

    tokio::fs::create_dir_all(Path::new(OLS_CONF).join("bpanel"))
        .await
        .map_err(util::friendly_io)?;
    let previous = tokio::fs::read_to_string(OLS_GENERATED).await.ok();
    util::write_atomic(Path::new(OLS_GENERATED), generated.as_bytes(), 0o644).await?;
    ensure_main_include().await?;
    if let Err(err) = restart().await {
        if let Some(old) = previous {
            let _ = util::write_atomic(Path::new(OLS_GENERATED), old.as_bytes(), 0o644).await;
            let _ = restart().await;
        }
        return Err(err);
    }
    Ok(())
}

pub async fn ensure_default(state: &AppState) -> AgentResult<()> {
    require_ols()?;
    tokio::fs::create_dir_all(Path::new(OLS_SSH_DIR))
        .await
        .map_err(util::friendly_io)?;
    let cert = Path::new(OLS_SSH_DIR).join("default.crt");
    let key = Path::new(OLS_SSH_DIR).join("default.key");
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
            return Err(AgentError::internal(
                "Could not create the default OLS certificate",
            ));
        }
    }
    write_global(state).await
}

/// Compile the site's `.htaccess` files into an OLS fragment. Proxy sites do
/// not serve files through OLS, so they are skipped.
async fn compiled_htaccess(state: &AppState, meta: &OlsMeta) -> String {
    if meta.kind == "proxy" || meta.docroot.is_empty() {
        return String::new();
    }
    let home = if meta.home.is_empty() {
        format!("/home/{}", meta.username)
    } else {
        meta.home.clone()
    };
    crate::ops::htaccess_apply::fragment_for(&meta.domain, &meta.docroot, &home, &meta.username)
        .await
}

pub async fn write_site_value(state: &AppState, value: Value) -> AgentResult<()> {
    let meta: OlsMeta = serde_json::from_value(value)
        .map_err(|_| AgentError::internal("Site metadata is corrupt"))?;
    let dir = vhost_dir(&meta.domain);
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(util::friendly_io)?;
    let extras = extras_for(state, &meta.domain).await;
    let htaccess = compiled_htaccess(state, &meta).await;
    util::write_atomic(
        &dir.join("vhconf.conf"),
        vhost_config(&meta, extras.as_ref(), &htaccess).as_bytes(),
        0o644,
    )
    .await?;
    write_global(state).await
}

pub async fn delete(state: &AppState, domain: &str) -> AgentResult<Value> {
    let _ = tokio::fs::remove_dir_all(vhost_dir(domain)).await;
    let _ =
        tokio::fs::remove_file(PathBuf::from(OLS_EXTRA_ROOT).join(format!("{domain}.json"))).await;
    // A deleted domain must not leave a compiled .htaccess fragment behind: a
    // later owner of the same name would inherit its denies, redirects and
    // realms if their own file failed to compile.
    let state_dir = PathBuf::from("/var/lib/bpanel/htaccess");
    let _ = tokio::fs::remove_file(state_dir.join(format!("{domain}.conf"))).await;
    let _ = tokio::fs::remove_file(state_dir.join(format!("{domain}.json"))).await;
    write_global(state).await?;
    Ok(json!({ "deleted": true, "domain": domain }))
}

pub async fn suspend(state: &AppState, domain: &str) -> AgentResult<Value> {
    tokio::fs::create_dir_all(state.config.state_dir.join("suspended-sites"))
        .await
        .ok();
    tokio::fs::write(
        state.config.state_dir.join("suspended-sites").join(domain),
        b"suspended",
    )
    .await
    .map_err(util::friendly_io)?;
    write_global(state).await?;
    Ok(json!({ "suspended": true, "domain": domain }))
}

pub async fn unsuspend(state: &AppState, domain: &str) -> AgentResult<Value> {
    let _ =
        tokio::fs::remove_file(state.config.state_dir.join("suspended-sites").join(domain)).await;
    write_global(state).await?;
    Ok(json!({ "suspended": false, "domain": domain }))
}

pub async fn extras_sync(state: &AppState, params: Value) -> AgentResult<Value> {
    require_ols()?;
    let domain = util::validate_domain(&util::str_param(&params, "domain")?)?;
    let cfg_value = params.get("config").cloned().unwrap_or_else(|| json!({}));
    let cfg: ExtrasConfig = serde_json::from_value(cfg_value).map_err(|e| {
        AgentError::bad_request("invalid_config", format!("Invalid site settings: {e}"))
    })?;
    // These values are rendered line-by-line into a root-owned OLS vhost:
    // a newline here would inject arbitrary directives (proxy to loopback,
    // disable access control, ...). Validate before anything is written.
    for rule in &cfg.redirects {
        let path_ok = rule.path.starts_with('/')
            && rule.path.len() <= 512
            && !rule.path.chars().any(|c| c.is_control() || c == ' ');
        let target_ok = rule.target.len() <= 2048
            && !rule.target.chars().any(|c| c.is_control())
            && !rule.target.contains("END_")
            && (rule.target.starts_with('/')
                || rule.target.starts_with("http://")
                || rule.target.starts_with("https://"));
        if !path_ok || !target_ok {
            return Err(AgentError::bad_request(
                "invalid_redirect",
                "Redirect path and target must be plain local paths or http(s) URLs",
            ));
        }
    }
    tokio::fs::create_dir_all(OLS_EXTRA_ROOT)
        .await
        .map_err(util::friendly_io)?;
    util::write_atomic(
        &PathBuf::from(OLS_EXTRA_ROOT).join(format!("{domain}.json")),
        serde_json::to_vec_pretty(&cfg).unwrap().as_slice(),
        0o600,
    )
    .await?;
    let mut meta = read_meta(state, &domain).await?;
    meta.php_ini = cfg.php_ini.clone();
    meta.index_files = cfg.index_files.clone();
    meta.force_https = cfg.force_https;
    let dir = vhost_dir(&domain);
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(util::friendly_io)?;
    let htaccess = compiled_htaccess(state, &meta).await;
    util::write_atomic(
        &dir.join("vhconf.conf"),
        vhost_config(&meta, Some(&cfg), &htaccess).as_bytes(),
        0o644,
    )
    .await?;
    util::write_atomic(
        &meta_path(state, &domain),
        serde_json::to_vec_pretty(&meta)
            .map_err(|_| AgentError::internal("Could not encode site metadata"))?
            .as_slice(),
        0o600,
    )
    .await?;
    write_global(state).await?;
    Ok(json!({
        "domain": domain,
        "redirects": cfg.redirects.len(),
        "privacy": cfg.privacy.len(),
        "error_pages": cfg.errors.len(),
        "force_https": meta.force_https
    }))
}

pub async fn list(_state: &AppState) -> AgentResult<Value> {
    Ok(json!({ "items": [] }))
}
