use std::path::Path;

use serde_json::{json, Value};

use crate::error::{AgentError, AgentResult};
use crate::util;
use crate::AppState;

fn require_wp() -> AgentResult<()> {
    if !util::command_exists("wp") {
        return Err(AgentError::unsupported(
            "WP-CLI is not installed on this node",
        ));
    }
    if !util::command_exists("php") {
        return Err(AgentError::unsupported(
            "PHP CLI is not installed on this node",
        ));
    }
    Ok(())
}

fn safe_slug(value: &str) -> AgentResult<String> {
    let slug = value.trim();
    if slug.is_empty()
        || slug.len() > 100
        || !slug
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
    {
        return Err(AgentError::bad_request(
            "invalid_slug",
            "Use lowercase letters, numbers, dashes and underscores",
        ));
    }
    Ok(slug.to_string())
}

fn docroot_for(state: &AppState, username: &str, domain: &str, raw: &str) -> AgentResult<String> {
    let home = state.config.home_root.join(username);
    let path = util::normalize_docroot(state, username, raw)?;
    if !Path::new(&path).starts_with(&home) {
        return Err(AgentError::bad_request(
            "invalid_docroot",
            "Document root must be inside the account home",
        ));
    }
    let _ = domain;
    Ok(path)
}

async fn run_wp(username: &str, home: &str, docroot: &str, args: &[String]) -> AgentResult<String> {
    let mut cmd: Vec<String> = vec![
        "-u".into(),
        username.into(),
        "--".into(),
        "env".into(),
        format!("HOME={home}"),
        format!("WP_CLI_CACHE_DIR={home}/.wp-cli/cache"),
        "wp".into(),
        format!("--path={docroot}"),
        "--no-color".into(),
    ];
    cmd.extend(args.iter().cloned());
    let out = util::run("runuser", cmd).await?;
    if !out.status.success() {
        let msg = format!(
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        return Err(AgentError::bad_request(
            "wp_error",
            util::truncate(msg.trim(), 1200),
        ));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

fn arg(value: impl Into<String>) -> String {
    value.into()
}

pub async fn install(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    require_wp()?;
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let domain = util::validate_domain(&util::str_param(&params, "domain")?)?;
    let docroot = docroot_for(
        state,
        &username,
        &domain,
        &util::str_param(&params, "docroot")?,
    )?;
    let title = util::str_param(&params, "title")?;
    if title.len() > 200 || title.chars().any(|c| c.is_control()) {
        return Err(AgentError::bad_request(
            "invalid_title",
            "Site title is invalid",
        ));
    }
    let admin_user = util::validate_username(&util::str_param(&params, "admin_user")?)?;
    let admin_email = util::validate_email(&util::str_param(&params, "admin_email")?)?;
    let admin_password = util::validate_db_password(&util::str_param(&params, "admin_password")?)?;
    let db_name = util::str_param(&params, "db_name")?;
    let db_user = util::str_param(&params, "db_user")?;
    let db_password = util::validate_db_password(&util::str_param(&params, "db_password")?)?;
    let db_host = params
        .get("db_host")
        .and_then(|v| v.as_str())
        .unwrap_or("localhost")
        .to_string();
    if !db_host
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || ".:-_".contains(c))
    {
        return Err(AgentError::bad_request(
            "invalid_db_host",
            "Database host is invalid",
        ));
    }
    let home = state
        .config
        .home_root
        .join(&username)
        .to_string_lossy()
        .to_string();
    tokio::fs::create_dir_all(&docroot)
        .await
        .map_err(util::friendly_io)?;
    let (uid, gid) = util::uid_gid(&username)?;
    let web_gid = util::group_gid("www-data").unwrap_or(gid);
    util::set_owner(Path::new(&docroot), uid, web_gid)?;

    let installed = Path::new(&docroot).join("wp-load.php").exists();
    if installed {
        return Err(AgentError::conflict(
            "WordPress is already installed in this document root",
        ));
    }
    if !Path::new(&docroot).join("index.php").exists()
        || !Path::new(&docroot).join("wp-settings.php").exists()
    {
        run_wp(
            &username,
            &home,
            &docroot,
            &[arg("core"), arg("download"), arg("--quiet")],
        )
        .await?;
    }
    if !Path::new(&docroot).join("wp-config.php").exists() {
        run_wp(
            &username,
            &home,
            &docroot,
            &[
                arg("config"),
                arg("create"),
                arg(format!("--dbname={db_name}")),
                arg(format!("--dbuser={db_user}")),
                arg(format!("--dbpass={db_password}")),
                arg(format!("--dbhost={db_host}")),
                arg("--dbprefix=wp_"),
                arg("--skip-check"),
                arg("--quiet"),
            ],
        )
        .await?;
    }
    let site_url = format!("https://{domain}");
    run_wp(
        &username,
        &home,
        &docroot,
        &[
            arg("core"),
            arg("install"),
            arg(format!("--url={site_url}")),
            arg(format!("--title={title}")),
            arg(format!("--admin_user={admin_user}")),
            arg(format!("--admin_password={admin_password}")),
            arg(format!("--admin_email={admin_email}")),
            arg("--skip-email"),
            arg("--quiet"),
        ],
    )
    .await?;
    let _ = run_wp(
        &username,
        &home,
        &docroot,
        &[
            arg("rewrite"),
            arg("structure"),
            arg("/%postname%/"),
            arg("--quiet"),
        ],
    )
    .await;
    let version = run_wp(&username, &home, &docroot, &[arg("core"), arg("version")])
        .await
        .unwrap_or_default();
    let _ = util::run(
        "chown",
        ["-R", &format!("{uid}:{web_gid}"), docroot.as_str()],
    )
    .await;
    Ok(
        json!({ "installed": true, "domain": domain, "docroot": docroot, "site_url": site_url, "version": version }),
    )
}

pub async fn info(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    require_wp()?;
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let domain = util::validate_domain(&util::str_param(&params, "domain")?)?;
    let docroot = docroot_for(
        state,
        &username,
        &domain,
        &util::str_param(&params, "docroot")?,
    )?;
    if !Path::new(&docroot).join("wp-load.php").exists() {
        return Err(AgentError::not_found(
            "WordPress is not installed in this document root",
        ));
    }
    let home = state
        .config
        .home_root
        .join(&username)
        .to_string_lossy()
        .to_string();
    let version = run_wp(&username, &home, &docroot, &[arg("core"), arg("version")]).await?;
    let plugins = run_wp(
        &username,
        &home,
        &docroot,
        &[arg("plugin"), arg("list"), arg("--format=json")],
    )
    .await
    .unwrap_or_else(|_| "[]".into());
    let themes = run_wp(
        &username,
        &home,
        &docroot,
        &[arg("theme"), arg("list"), arg("--format=json")],
    )
    .await
    .unwrap_or_else(|_| "[]".into());
    let update = run_wp(
        &username,
        &home,
        &docroot,
        &[arg("core"), arg("check-update"), arg("--format=json")],
    )
    .await
    .unwrap_or_else(|_| "[]".into());
    Ok(json!({
        "version": version,
        "plugins": serde_json::from_str::<Value>(&plugins).unwrap_or(json!([])),
        "themes": serde_json::from_str::<Value>(&themes).unwrap_or(json!([])),
        "update": serde_json::from_str::<Value>(&update).unwrap_or(json!([])),
    }))
}

pub async fn action(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    require_wp()?;
    let username = util::validate_username(&util::str_param(&params, "username")?)?;
    let domain = util::validate_domain(&util::str_param(&params, "domain")?)?;
    let docroot = docroot_for(
        state,
        &username,
        &domain,
        &util::str_param(&params, "docroot")?,
    )?;
    let action = util::str_param(&params, "action")?;
    let home = state
        .config
        .home_root
        .join(&username)
        .to_string_lossy()
        .to_string();
    let slug = params
        .get("slug")
        .and_then(|v| v.as_str())
        .map(|s| safe_slug(s))
        .transpose()?;
    let result = match action.as_str() {
        "update_core" => {
            run_wp(
                &username,
                &home,
                &docroot,
                &[arg("core"), arg("update"), arg("--quiet")],
            )
            .await?
        }
        "update_plugins" => {
            run_wp(
                &username,
                &home,
                &docroot,
                &[arg("plugin"), arg("update"), arg("--all"), arg("--quiet")],
            )
            .await?
        }
        "update_themes" => {
            run_wp(
                &username,
                &home,
                &docroot,
                &[arg("theme"), arg("update"), arg("--all"), arg("--quiet")],
            )
            .await?
        }
        "install_plugin" => {
            let slug = slug.ok_or_else(|| {
                AgentError::bad_request("missing_slug", "Plugin slug is required")
            })?;
            run_wp(
                &username,
                &home,
                &docroot,
                &[
                    arg("plugin"),
                    arg("install"),
                    arg(slug),
                    arg("--activate"),
                    arg("--quiet"),
                ],
            )
            .await?
        }
        "activate_plugin" => {
            let slug = slug.ok_or_else(|| {
                AgentError::bad_request("missing_slug", "Plugin slug is required")
            })?;
            run_wp(
                &username,
                &home,
                &docroot,
                &[arg("plugin"), arg("activate"), arg(slug), arg("--quiet")],
            )
            .await?
        }
        "deactivate_plugin" => {
            let slug = slug.ok_or_else(|| {
                AgentError::bad_request("missing_slug", "Plugin slug is required")
            })?;
            run_wp(
                &username,
                &home,
                &docroot,
                &[arg("plugin"), arg("deactivate"), arg(slug), arg("--quiet")],
            )
            .await?
        }
        "delete_plugin" => {
            let slug = slug.ok_or_else(|| {
                AgentError::bad_request("missing_slug", "Plugin slug is required")
            })?;
            run_wp(
                &username,
                &home,
                &docroot,
                &[arg("plugin"), arg("delete"), arg(slug), arg("--quiet")],
            )
            .await?
        }
        "install_theme" => {
            let slug = slug
                .ok_or_else(|| AgentError::bad_request("missing_slug", "Theme slug is required"))?;
            run_wp(
                &username,
                &home,
                &docroot,
                &[
                    arg("theme"),
                    arg("install"),
                    arg(slug),
                    arg("--activate"),
                    arg("--quiet"),
                ],
            )
            .await?
        }
        "activate_theme" => {
            let slug = slug
                .ok_or_else(|| AgentError::bad_request("missing_slug", "Theme slug is required"))?;
            run_wp(
                &username,
                &home,
                &docroot,
                &[arg("theme"), arg("activate"), arg(slug), arg("--quiet")],
            )
            .await?
        }
        "cache_flush" => run_wp(&username, &home, &docroot, &[arg("cache"), arg("flush")]).await?,
        "maintenance_on" => {
            run_wp(
                &username,
                &home,
                &docroot,
                &[arg("maintenance-mode"), arg("activate")],
            )
            .await?
        }
        "maintenance_off" => {
            run_wp(
                &username,
                &home,
                &docroot,
                &[arg("maintenance-mode"), arg("deactivate")],
            )
            .await?
        }
        _ => {
            return Err(AgentError::bad_request(
                "invalid_action",
                "Unknown WordPress action",
            ))
        }
    };
    Ok(json!({ "action": action, "output": util::truncate(result.trim(), 1200) }))
}
