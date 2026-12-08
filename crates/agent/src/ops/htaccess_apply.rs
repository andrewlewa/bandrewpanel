//! Apply compiled `.htaccess` plans to OpenLiteSpeed virtual hosts.
//!
//! OpenLiteSpeed only understands `mod_rewrite` inside `.htaccess` and silently
//! ignores every other directive, including access control. BPanel therefore
//! discovers every `.htaccess` below a document root, compiles it with
//! [`crate::ops::htaccess`] and injects the generated native configuration into
//! the vhost. `autoLoadHtaccess` is always disabled so nothing is applied twice
//! and nothing can be dropped without a diagnostic.

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use walkdir::WalkDir;

use crate::error::AgentResult;
use crate::ops::htaccess::{self, Diagnostic, Severity, SourceFile};
use crate::util;

/// Hard limits so one account cannot turn a web request into a config bomb.
pub const MAX_FILES: usize = 200;
pub const MAX_DEPTH: usize = 8;
pub const MAX_BYTES: u64 = 131_072;
const STATE_DIR: &str = "/var/lib/bpanel/htaccess";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredDiagnostic {
    pub file: String,
    pub line: usize,
    pub severity: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SiteReport {
    pub domain: String,
    pub compiled_at: String,
    pub files: Vec<String>,
    pub digest: String,
    pub applied: bool,
    pub diagnostics: Vec<StoredDiagnostic>,
}

impl SiteReport {
    pub fn errors(&self) -> usize {
        self.diagnostics
            .iter()
            .filter(|item| item.severity == "error")
            .count()
    }

    pub fn warnings(&self) -> usize {
        self.diagnostics
            .iter()
            .filter(|item| item.severity == "warning")
            .count()
    }
}

fn state_path(domain: &str) -> PathBuf {
    PathBuf::from(STATE_DIR).join(format!("{domain}.json"))
}

fn fragment_path(domain: &str) -> PathBuf {
    PathBuf::from(STATE_DIR).join(format!("{domain}.conf"))
}

fn relative_uri(docroot: &Path, file: &Path) -> String {
    let parent = file.parent().unwrap_or(docroot);
    let rel = parent.strip_prefix(docroot).unwrap_or(Path::new(""));
    let mut uri = String::from("/");
    for component in rel.components() {
        if let std::path::Component::Normal(name) = component {
            uri.push_str(&name.to_string_lossy());
            uri.push('/');
        }
    }
    uri
}

/// Discover and load every `.htaccess` below `docroot`.
///
/// The walk never follows symlinks and rejects symlinked files that resolve
/// outside the document root, so a tenant cannot make the compiler read another
/// account's configuration.
pub fn discover(docroot: &str) -> (Vec<SourceFile>, Vec<String>, Vec<Diagnostic>) {
    let mut files = Vec::new();
    let mut paths = Vec::new();
    let mut diagnostics = Vec::new();
    let root = Path::new(docroot);
    if !root.is_dir() {
        return (files, paths, diagnostics);
    }
    let canonical_root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let mut truncated = false;
    for entry in WalkDir::new(root)
        .max_depth(MAX_DEPTH)
        .follow_links(false)
        .into_iter()
    {
        let Ok(entry) = entry else { continue };
        if !entry.file_type().is_file() {
            continue;
        }
        if entry.file_name() != ".htaccess" {
            continue;
        }
        let path = entry.path();
        if path
            .canonicalize()
            .map(|real| !real.starts_with(&canonical_root))
            .unwrap_or(true)
        {
            diagnostics.push(Diagnostic {
                file: path.to_string_lossy().to_string(),
                line: 0,
                severity: Severity::Error,
                message: "The file resolves outside the document root".into(),
            });
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        if metadata.len() > MAX_BYTES {
            diagnostics.push(Diagnostic {
                file: path.to_string_lossy().to_string(),
                line: 0,
                severity: Severity::Error,
                message: format!(
                    "The file is larger than {} KB and was not applied",
                    MAX_BYTES / 1024
                ),
            });
            continue;
        }
        if files.len() >= MAX_FILES {
            truncated = true;
            break;
        }
        let Ok(content) = std::fs::read_to_string(path) else {
            diagnostics.push(Diagnostic {
                file: path.to_string_lossy().to_string(),
                line: 0,
                severity: Severity::Error,
                message: "The file is not valid UTF-8 text".into(),
            });
            continue;
        };
        paths.push(path.to_string_lossy().to_string());
        files.push(SourceFile {
            path: path.to_string_lossy().to_string(),
            dir_uri: relative_uri(root, path),
            content,
        });
    }
    if truncated {
        diagnostics.push(Diagnostic {
            file: docroot.to_string(),
            line: 0,
            severity: Severity::Error,
            message: format!("Only the first {MAX_FILES} .htaccess files are applied"),
        });
    }
    (files, paths, diagnostics)
}

/// Digest of path, mtime and size for cheap change detection.
pub fn digest(paths: &[String]) -> String {
    let mut hasher = Sha256::new();
    for path in paths {
        hasher.update(path.as_bytes());
        if let Ok(metadata) = std::fs::metadata(path) {
            hasher.update(metadata.len().to_le_bytes());
            if let Ok(modified) = metadata.modified() {
                if let Ok(since) = modified.duration_since(UNIX_EPOCH) {
                    hasher.update(since.as_nanos().to_le_bytes());
                }
            }
        }
    }
    format!("{:x}", hasher.finalize())
}

fn to_stored(diagnostics: &[Diagnostic]) -> Vec<StoredDiagnostic> {
    diagnostics
        .iter()
        .map(|item| StoredDiagnostic {
            file: item.file.clone(),
            line: item.line,
            severity: match item.severity {
                Severity::Error => "error".into(),
                Severity::Warning => "warning".into(),
            },
            message: item.message.clone(),
        })
        .collect()
}

fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}

pub async fn load_report(domain: &str) -> Option<SiteReport> {
    let raw = tokio::fs::read(state_path(domain)).await.ok()?;
    serde_json::from_slice(&raw).ok()
}

/// Last successfully applied fragment, used when regenerating vhosts without
/// re-reading a document root (for example when rewriting the listener map).
pub async fn stored_fragment(domain: &str) -> String {
    tokio::fs::read_to_string(fragment_path(domain))
        .await
        .unwrap_or_default()
}

/// Verify that a realm file is a regular file that really lives inside the
/// account home. The compiler only sees strings, so symlinks are resolved here,
/// where the agent runs as root and must not be tricked into reading `/etc`.
fn check_auth_file(file: &str, home: &str) -> Result<String, String> {
    let meta = std::fs::symlink_metadata(file)
        .map_err(|_| format!("auth file '{file}' cannot be read"))?;
    if meta.file_type().is_symlink() {
        return Err(format!("auth file '{file}' must not be a symbolic link"));
    }
    if !meta.is_file() {
        return Err(format!("auth file '{file}' must be a regular file"));
    }
    let home_real = std::fs::canonicalize(home)
        .map_err(|_| "the account home directory cannot be resolved".to_string())?;
    let real = std::fs::canonicalize(file)
        .map_err(|_| format!("auth file '{file}' cannot be resolved"))?;
    if !real.starts_with(&home_real) {
        return Err(format!(
            "auth file '{file}' resolves outside the account home"
        ));
    }
    Ok(real.to_string_lossy().to_string())
}

fn auth_file_problem(plan: &htaccess::SitePlan, home: &str) -> Option<String> {
    for config in &plan.directories {
        let Some(auth) = &config.auth else { continue };
        if auth.require.is_empty() {
            continue;
        }
        for file in [&auth.user_file, &auth.group_file].into_iter().flatten() {
            if let Err(message) = check_auth_file(file, home) {
                return Some(message);
            }
        }
    }
    None
}

/// Copy every referenced password/group file into the vhost directory so the
/// web server user can read it without making the account's own file world
/// readable. The rendered fragment is rewritten to point at the copy.
fn publish_auth_files(
    domain: &str,
    plan: &htaccess::SitePlan,
    home: &str,
    mut fragment: String,
) -> Result<String, String> {
    if let Some(message) = auth_file_problem(plan, home) {
        return Err(message);
    }
    let dir = PathBuf::from("/usr/local/lsws/conf/vhosts").join(domain);
    std::fs::create_dir_all(&dir)
        .map_err(|_| "the vhost directory cannot be created".to_string())?;
    let mut seen: Vec<String> = Vec::new();
    let mut files: Vec<String> = Vec::new();
    for config in &plan.directories {
        let Some(auth) = &config.auth else { continue };
        if auth.require.is_empty() {
            continue;
        }
        if let Some(file) = &auth.user_file {
            files.push(file.clone());
        }
        if let Some(file) = &auth.group_file {
            files.push(file.clone());
        }
    }
    for file in files {
        if seen.iter().any(|item| item == &file) {
            continue;
        }
        seen.push(file.clone());
        let real = check_auth_file(&file, home)?;
        let destination = dir.join(format!("bpanel-auth-{}", seen.len()));
        let bytes =
            std::fs::read(&real).map_err(|_| format!("auth file '{file}' cannot be read"))?;
        std::fs::write(&destination, bytes)
            .map_err(|_| "the auth file copy cannot be written".to_string())?;
        let _ = std::fs::set_permissions(&destination, std::fs::Permissions::from_mode(0o640));
        let _ = std::process::Command::new("chown")
            .arg("root:www-data")
            .arg(&destination)
            .status();
        fragment = fragment.replace(
            &format!("location {file}"),
            &format!("location {}", destination.display()),
        );
    }
    Ok(fragment)
}

/// Compile a site and return the OLS fragment to embed in its vhost.
///
/// On any compilation error the previous good fragment is returned unchanged,
/// so a broken upload can never silently drop an access-control rule.
pub async fn fragment_for(domain: &str, docroot: &str, home: &str, username: &str) -> String {
    let (files, paths, mut diagnostics) = discover(docroot);
    if files.is_empty() {
        // Removing the last .htaccess must also remove the compiled fragment,
        // otherwise the old rules would keep running from the stored copy.
        let _ = tokio::fs::remove_file(fragment_path(domain)).await;
        let report = SiteReport {
            domain: domain.to_string(),
            compiled_at: now(),
            files: Vec::new(),
            digest: digest(&paths),
            applied: true,
            diagnostics: Vec::new(),
        };
        if let Ok(text) = serde_json::to_vec_pretty(&report) {
            util::write_atomic(&state_path(domain), &text, 0o644)
                .await
                .ok();
        }
        return String::new();
    }
    let plan = htaccess::compile_site(&files, home);
    diagnostics.extend(plan.diagnostics.iter().cloned());
    let state_dir = PathBuf::from(STATE_DIR);
    let _ = tokio::fs::create_dir_all(&state_dir).await;

    let rendered = htaccess::render(&plan);
    let (fragment, applied) = match rendered.as_ref() {
        Ok(text) if !diagnostics.iter().any(|d| d.severity == Severity::Error) => {
            match publish_auth_files(domain, &plan, home, text.clone()) {
                Ok(published) => {
                    util::write_atomic(&fragment_path(domain), published.as_bytes(), 0o644)
                        .await
                        .ok();
                    (published, true)
                }
                Err(message) => {
                    diagnostics.push(Diagnostic {
                        file: domain.to_string(),
                        line: 0,
                        severity: Severity::Error,
                        message,
                    });
                    (
                        tokio::fs::read_to_string(fragment_path(domain))
                            .await
                            .unwrap_or_default(),
                        false,
                    )
                }
            }
        }
        Ok(_) | Err(_) => {
            let previous = tokio::fs::read_to_string(fragment_path(domain))
                .await
                .unwrap_or_default();
            if previous.trim().is_empty() {
                // Fail closed: a broken .htaccess with no last-good plan must not
                // leave the site serving files that the file was meant to hide.
                ("context / {\n  allowBrowse 0\n}\n".to_string(), false)
            } else {
                (previous, false)
            }
        }
    };

    if !applied {
        let reason = rendered
            .err()
            .or_else(|| {
                diagnostics
                    .iter()
                    .find(|d| d.severity == Severity::Error)
                    .map(|d| d.message.clone())
            })
            .unwrap_or_else(|| "the plan could not be applied".into());
        tracing::warn!(
            domain = %domain,
            owner = %username,
            error = %reason,
            "htaccess plan rejected; keeping the previous configuration"
        );
    }

    let report = SiteReport {
        domain: domain.to_string(),
        compiled_at: now(),
        files: paths.clone(),
        digest: digest(&paths),
        applied,
        diagnostics: to_stored(&diagnostics),
    };
    if let Ok(text) = serde_json::to_vec_pretty(&report) {
        util::write_atomic(&state_path(domain), &text, 0o644)
            .await
            .ok();
    }
    fragment
}

/// Recompile one site after an `.htaccess` change.
pub async fn refresh_site(state: &crate::AppState, domain: &str) -> AgentResult<()> {
    let path = state
        .config
        .state_dir
        .join("sites")
        .join(format!("{domain}.json"));
    let raw = tokio::fs::read(&path).await.map_err(util::friendly_io)?;
    let value: serde_json::Value = serde_json::from_slice(&raw)
        .map_err(|_| crate::error::AgentError::internal("Site metadata is corrupt"))?;
    crate::ops::ols::write_site_value(state, value).await?;
    Ok(())
}

/// Validate an `.htaccess` write against the whole site plan before it lands on
/// disk. Uses the same compiler as the running configuration, so the editor can
/// never save something the renderer would later refuse.
pub fn validate_write(
    state: &crate::AppState,
    username: &str,
    target: &Path,
    content: &str,
) -> Result<(), String> {
    let sites_dir = state.config.state_dir.join("sites");
    let Ok(entries) = std::fs::read_dir(&sites_dir) else {
        return Ok(());
    };
    let mut site: Option<(String, String, String)> = None;
    for entry in entries.flatten() {
        if entry.path().extension().and_then(|value| value.to_str()) != Some("json") {
            continue;
        }
        let Ok(raw) = std::fs::read(entry.path()) else {
            continue;
        };
        let Ok(meta) = serde_json::from_slice::<serde_json::Value>(&raw) else {
            continue;
        };
        let get = |key: &str| meta.get(key).and_then(|value| value.as_str()).unwrap_or("");
        if get("username") != username {
            continue;
        }
        let docroot = get("docroot");
        if docroot.is_empty() || !target.starts_with(docroot) {
            continue;
        }
        let home = if get("home").is_empty() {
            format!("/home/{username}")
        } else {
            get("home").to_string()
        };
        site = Some((get("domain").to_string(), docroot.to_string(), home));
        break;
    }
    let Some((_domain, docroot, home)) = site else {
        return Ok(());
    };
    let (mut files, _paths, mut diagnostics) = discover(&docroot);
    files.retain(|file| Path::new(&file.path) != target);
    // A broken file elsewhere must not block editing this one: it is reported
    // by its own save, so leave it out of the validation set.
    files.retain(|file| {
        !htaccess::compile_with_home(std::slice::from_ref(file), &home).has_errors()
    });
    files.push(SourceFile {
        path: target.to_string_lossy().to_string(),
        dir_uri: relative_uri(Path::new(&docroot), target),
        content: content.to_string(),
    });
    let plan = htaccess::compile_site(&files, &home);
    diagnostics.extend(plan.diagnostics.iter().cloned());
    if let Some(error) = diagnostics
        .iter()
        .find(|item| item.severity == Severity::Error)
    {
        return Err(format!(
            "line {}: {}",
            if error.line == 0 { 1 } else { error.line },
            error.message
        ));
    }
    if let Some(message) = auth_file_problem(&plan, &home) {
        return Err(message);
    }
    htaccess::render(&plan).map(|_| ())
}

pub async fn report_op(_state: &crate::AppState, params: Value) -> AgentResult<Value> {
    let domain = util::validate_domain(&util::str_param(&params, "domain")?)?;
    Ok(report(&domain).await)
}

pub async fn report(domain: &str) -> Value {
    match load_report(domain).await {
        Some(report) => json!({
            "domain": report.domain,
            "compiled_at": report.compiled_at,
            "applied": report.applied,
            "files": report.files,
            "diagnostics": report.diagnostics,
            "errors": report.errors(),
            "warnings": report.warnings(),
        }),
        None => json!({
            "domain": domain,
            "compiled_at": null,
            "applied": false,
            "files": [],
            "diagnostics": [],
            "errors": 0,
            "warnings": 0,
        }),
    }
}

/// Recompile every site whose `.htaccess` files changed since the last pass.
/// Returns the domains that were recompiled.
pub async fn sync_changed(state: &crate::AppState) -> AgentResult<Vec<String>> {
    let mut changed = Vec::new();
    let mut dir = match tokio::fs::read_dir(state.config.state_dir.join("sites")).await {
        Ok(dir) => dir,
        Err(_) => return Ok(changed),
    };
    while let Ok(Some(entry)) = dir.next_entry().await {
        if entry.path().extension().and_then(|value| value.to_str()) != Some("json") {
            continue;
        }
        let Ok(raw) = tokio::fs::read(entry.path()).await else {
            continue;
        };
        let Ok(meta) = serde_json::from_slice::<serde_json::Value>(&raw) else {
            continue;
        };
        let Some(domain) = meta.get("domain").and_then(|value| value.as_str()) else {
            continue;
        };
        let Some(docroot) = meta.get("docroot").and_then(|value| value.as_str()) else {
            continue;
        };
        if domain.is_empty() || docroot.is_empty() {
            continue;
        }
        let (_, paths, _) = discover(docroot);
        let current = digest(&paths);
        let previous = load_report(domain).await.map(|report| report.digest);
        if previous.as_deref() == Some(current.as_str()) {
            continue;
        }
        if crate::ops::ols::write_site_value(state, meta.clone())
            .await
            .is_ok()
        {
            changed.push(domain.to_string());
        }
    }
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relative_uri_maps_nested_directories() {
        let root = Path::new("/home/alice/public_html");
        assert_eq!(relative_uri(root, &root.join(".htaccess")), "/".to_string());
        assert_eq!(
            relative_uri(root, &root.join("blog/.htaccess")),
            "/blog/".to_string()
        );
        assert_eq!(
            relative_uri(root, &root.join("blog/wp-admin/.htaccess")),
            "/blog/wp-admin/".to_string()
        );
    }

    #[test]
    fn digest_changes_with_content() {
        let dir = std::env::temp_dir().join(format!("bpanel-htaccess-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join(".htaccess");
        std::fs::write(&file, "RewriteEngine On\n").unwrap();
        let path = file.to_string_lossy().to_string();
        let first = digest(std::slice::from_ref(&path));
        std::thread::sleep(std::time::Duration::from_millis(10));
        std::fs::write(&file, "RewriteEngine On\nRewriteRule ^ x [L]\n").unwrap();
        let second = digest(std::slice::from_ref(&path));
        assert_ne!(first, second);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn auth_files_must_not_be_symlinks() {
        let dir = std::env::temp_dir().join(format!("bpanel-auth-{}", std::process::id()));
        let home = dir.join("home");
        std::fs::create_dir_all(&home).unwrap();
        let link = home.join(".htpasswd");
        let _ = std::fs::remove_file(&link);
        std::os::unix::fs::symlink("/etc/passwd", &link).unwrap();
        let err = check_auth_file(link.to_str().unwrap(), home.to_str().unwrap())
            .expect_err("symlink must be refused");
        assert!(err.contains("symbolic link"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn regular_auth_files_inside_the_home_are_accepted() {
        let dir = std::env::temp_dir().join(format!("bpanel-auth-ok-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join(".htpasswd");
        std::fs::write(&file, "user:hash\n").unwrap();
        let real = check_auth_file(file.to_str().unwrap(), dir.to_str().unwrap()).expect("ok");
        assert!(real.starts_with(dir.to_str().unwrap()));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
