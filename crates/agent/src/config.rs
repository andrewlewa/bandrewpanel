use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
pub struct Config {
    #[serde(default)]
    pub node_id: String,
    #[serde(default)]
    pub secret: String,
    #[serde(default = "default_bind")]
    pub bind: String,
    #[serde(default = "default_state_dir")]
    pub state_dir: PathBuf,
    #[serde(default = "default_home_root")]
    pub home_root: PathBuf,
    #[serde(default = "default_backup_dir")]
    pub backup_dir: PathBuf,
    #[serde(default = "default_vmail")]
    pub vmail_root: PathBuf,
    #[serde(default = "default_php_fpm")]
    pub php_fpm_dir: String,
    #[serde(default = "default_web_server")]
    pub web_server: String,
    #[serde(default = "default_http_port")]
    pub web_http_port: u16,
    #[serde(default = "default_https_port")]
    pub web_https_port: u16,
    #[serde(default = "default_backend_http_port")]
    pub backend_http_port: u16,
    #[serde(default = "default_backend_https_port")]
    pub backend_https_port: u16,
    #[serde(default)]
    pub panel_domain: String,
    #[serde(default)]
    pub panel_url: Option<String>,
}

fn default_bind() -> String {
    "127.0.0.1:8443".into()
}
fn default_state_dir() -> PathBuf {
    PathBuf::from("/var/lib/bpanel")
}
fn default_home_root() -> PathBuf {
    PathBuf::from("/home")
}
fn default_backup_dir() -> PathBuf {
    PathBuf::from("/var/backups/bpanel")
}
fn default_vmail() -> PathBuf {
    PathBuf::from("/var/vmail")
}
fn default_php_fpm() -> String {
    "/etc/php".into()
}
fn default_web_server() -> String {
    "nginx".into()
}
fn default_http_port() -> u16 {
    80
}
fn default_https_port() -> u16 {
    443
}
fn default_backend_http_port() -> u16 {
    8080
}
fn default_backend_https_port() -> u16 {
    8448
}

impl Default for Config {
    fn default() -> Self {
        Self {
            node_id: String::new(),
            secret: String::new(),
            bind: default_bind(),
            state_dir: default_state_dir(),
            home_root: default_home_root(),
            backup_dir: default_backup_dir(),
            vmail_root: default_vmail(),
            php_fpm_dir: default_php_fpm(),
            web_server: default_web_server(),
            web_http_port: default_http_port(),
            web_https_port: default_https_port(),
            backend_http_port: default_backend_http_port(),
            backend_https_port: default_backend_https_port(),
            panel_domain: String::new(),
            panel_url: None,
        }
    }
}

impl Config {
    pub fn load(path: Option<&Path>) -> Result<Self> {
        let mut cfg = Config::default();
        let candidates = path.map(|p| vec![p.to_path_buf()]).unwrap_or_else(|| {
            vec![
                PathBuf::from("/etc/bpanel/agent.toml"),
                PathBuf::from("agent.toml"),
            ]
        });
        for candidate in candidates {
            if candidate.exists() {
                let raw = std::fs::read_to_string(&candidate)
                    .with_context(|| format!("cannot read {}", candidate.display()))?;
                cfg = toml::from_str(&raw)
                    .with_context(|| format!("invalid config {}", candidate.display()))?;
                let mode = std::fs::metadata(&candidate)?.permissions().mode() & 0o777;
                if mode & 0o077 != 0 && nix::unistd::Uid::effective().is_root() {
                    tracing::warn!(path = %candidate.display(), "config file is readable by other users; chmod 600 it");
                }
                break;
            }
        }
        if let Ok(v) = std::env::var("BPANEL_NODE_ID") {
            cfg.node_id = v;
        }
        if let Ok(v) = std::env::var("BPANEL_AGENT_SECRET") {
            cfg.secret = v;
        }
        if let Ok(v) = std::env::var("BPANEL_BIND") {
            cfg.bind = v;
        }
        if let Ok(v) = std::env::var("BPANEL_STATE_DIR") {
            cfg.state_dir = v.into();
        }
        if let Ok(v) = std::env::var("BPANEL_HOME_ROOT") {
            cfg.home_root = v.into();
        }
        if let Ok(v) = std::env::var("BPANEL_WEB_SERVER") {
            cfg.web_server = v;
        }
        if let Ok(v) = std::env::var("BPANEL_PANEL_DOMAIN") {
            cfg.panel_domain = v;
        }
        Ok(cfg)
    }
}

use std::os::unix::fs::PermissionsExt;
