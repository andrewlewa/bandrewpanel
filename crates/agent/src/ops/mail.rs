use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{AgentError, AgentResult};
use crate::util;
use crate::AppState;

const MAIL_STATE: &str = "/var/lib/bpanel/mail";
const POSTFIX_DIR: &str = "/etc/postfix/bpanel";
const DOVECOT_DIR: &str = "/etc/dovecot/bpanel";
const VMAIL_UID: u32 = 5000;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct MailAccountState {
    email: String,
    password_hash: String,
    quota_mb: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct AliasState {
    source: String,
    destination: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct DomainState {
    domain: String,
    #[serde(default)]
    catch_all: Option<String>,
    #[serde(default)]
    routing: String,
    #[serde(default)]
    remote_host: Option<String>,
    accounts: Vec<MailAccountState>,
    aliases: Vec<AliasState>,
    updated_at: String,
}

fn require_mail() -> AgentResult<()> {
    if !util::command_exists("postfix") || !util::command_exists("postmap") {
        return Err(AgentError::unsupported(
            "Postfix is not installed on this node",
        ));
    }
    if !util::command_exists("dovecot") {
        return Err(AgentError::unsupported(
            "Dovecot is not installed on this node",
        ));
    }
    Ok(())
}

async fn hash_password(password: &str) -> AgentResult<String> {
    let out = util::run_stdin(
        "openssl",
        ["passwd", "-6", "-stdin"],
        &format!("{password}\n"),
    )
    .await?;
    if !out.status.success() {
        return Err(AgentError::internal("Could not hash the mailbox password"));
    }
    let hash = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if !hash.starts_with("$6$") {
        return Err(AgentError::internal("Unexpected password hash format"));
    }
    Ok(hash)
}

fn state_path(domain: &str) -> PathBuf {
    PathBuf::from(MAIL_STATE).join(format!("{domain}.json"))
}

async fn ensure_vmail() -> AgentResult<()> {
    let exists = std::fs::read_to_string("/etc/passwd")
        .map(|p| p.lines().any(|l| l.starts_with("vmail:")))
        .unwrap_or(false);
    if !exists {
        let _ = util::run("groupadd", ["-g", &VMAIL_UID.to_string(), "vmail"]).await;
        let uid = VMAIL_UID.to_string();
        let out = util::run(
            "useradd",
            [
                "-u",
                &uid,
                "-g",
                "vmail",
                "-d",
                "/var/vmail",
                "-s",
                "/usr/sbin/nologin",
                "vmail",
            ],
        )
        .await?;
        if !out.status.success() {
            return Err(AgentError::internal(
                "Could not create the vmail system user",
            ));
        }
    }
    tokio::fs::create_dir_all("/var/vmail").await?;
    util::set_owner(std::path::Path::new("/var/vmail"), VMAIL_UID, VMAIL_UID)?;
    Ok(())
}

async fn write_global_config() -> AgentResult<(usize, usize)> {
    let mut domains: Vec<String> = Vec::new();
    let mut mailboxes: Vec<String> = Vec::new();
    let mut aliases: Vec<String> = Vec::new();
    let mut users: Vec<String> = Vec::new();
    let mut transports: Vec<String> = Vec::new();

    if let Ok(mut rd) = tokio::fs::read_dir(MAIL_STATE).await {
        while let Ok(Some(entry)) = rd.next_entry().await {
            if entry.path().extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let Ok(raw) = tokio::fs::read(entry.path()).await else {
                continue;
            };
            let Ok(state) = serde_json::from_slice::<DomainState>(&raw) else {
                continue;
            };
            domains.push(format!("{} OK", state.domain));
            for account in &state.accounts {
                let Some((local, _)) = account.email.split_once('@') else {
                    continue;
                };
                let home = format!("/var/vmail/{}/{}", state.domain, local);
                mailboxes.push(format!(
                    "{} {}/{}/Maildir/",
                    account.email, state.domain, local
                ));
                users.push(format!(
                    "{}:{}:{}:{}::{}::userdb_quota_storage_size={}M",
                    account.email,
                    account.password_hash,
                    VMAIL_UID,
                    VMAIL_UID,
                    home,
                    account.quota_mb
                ));
                let _ = tokio::fs::create_dir_all(format!("{home}/Maildir/new")).await;
                let _ = tokio::fs::create_dir_all(format!("{home}/Maildir/cur")).await;
                let _ = tokio::fs::create_dir_all(format!("{home}/Maildir/tmp")).await;
                let _ = util::run("chown", ["-R", "vmail:vmail", &home]).await;
            }
            for alias in &state.aliases {
                aliases.push(format!("{} {}", alias.source, alias.destination));
            }
            if let Some(catch) = &state.catch_all {
                aliases.push(format!("@{} {}", state.domain, catch));
            }
            if state.routing == "remote" {
                if let Some(host) = state.remote_host.as_deref().filter(|h| !h.is_empty()) {
                    transports.push(format!("{} smtp:[{}]:25", state.domain, host));
                }
            }
        }
    }
    tokio::fs::create_dir_all(POSTFIX_DIR).await?;
    tokio::fs::create_dir_all(DOVECOT_DIR).await?;
    util::write_atomic(
        &PathBuf::from(POSTFIX_DIR).join("domains"),
        (domains.join("\n") + "\n").as_bytes(),
        0o644,
    )
    .await?;
    util::write_atomic(
        &PathBuf::from(POSTFIX_DIR).join("mailboxes"),
        (mailboxes.join("\n") + "\n").as_bytes(),
        0o644,
    )
    .await?;
    util::write_atomic(
        &PathBuf::from(POSTFIX_DIR).join("aliases"),
        (aliases.join("\n") + "\n").as_bytes(),
        0o644,
    )
    .await?;
    util::write_atomic(
        &PathBuf::from(POSTFIX_DIR).join("transports"),
        (transports.join("\n") + "\n").as_bytes(),
        0o644,
    )
    .await?;
    util::write_atomic(
        &PathBuf::from(DOVECOT_DIR).join("users"),
        (users.join("\n") + "\n").as_bytes(),
        0o640,
    )
    .await?;
    let users_path = PathBuf::from(DOVECOT_DIR).join("users");
    let _ = util::set_owner(&users_path, 0, util::group_gid("dovecot").unwrap_or(0));

    for file in ["domains", "mailboxes", "aliases", "transports"] {
        let path = format!("{POSTFIX_DIR}/{file}");
        let out = util::run("postmap", [path.as_str()]).await?;
        if !out.status.success() {
            return Err(AgentError::internal(format!(
                "postmap failed for {file}: {}",
                util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 400)
            )));
        }
    }

    let settings = [
        (
            "virtual_mailbox_domains",
            format!("hash:{POSTFIX_DIR}/domains"),
        ),
        (
            "virtual_mailbox_maps",
            format!("hash:{POSTFIX_DIR}/mailboxes"),
        ),
        ("virtual_alias_maps", format!("hash:{POSTFIX_DIR}/aliases")),
        ("transport_maps", format!("hash:{POSTFIX_DIR}/transports")),
        ("virtual_mailbox_base", "/var/vmail".to_string()),
        ("virtual_uid_maps", format!("static:{VMAIL_UID}")),
        ("virtual_gid_maps", format!("static:{VMAIL_UID}")),
        ("virtual_minimum_uid", "100".to_string()),
        (
            "virtual_transport",
            "lmtp:unix:private/dovecot-lmtp".to_string(),
        ),
    ];
    for (key, value) in settings {
        let out = util::run("postconf", ["-e", &format!("{key}={value}")]).await?;
        if !out.status.success() {
            return Err(AgentError::internal(format!("postconf failed for {key}")));
        }
    }

    let version_out = util::run("dovecot", ["--version"]).await?;
    let version = String::from_utf8_lossy(&version_out.stdout)
        .trim()
        .to_string();
    let legacy_dovecot =
        version.starts_with("2.1") || version.starts_with("2.2") || version.starts_with("2.3");

    let dovecot_conf = if legacy_dovecot {
        format!(
            r#"# Managed by BPanel — virtual mail configuration (Dovecot 2.3)
mail_location = maildir:~/Maildir
mail_uid = {uid}
mail_gid = {uid}
first_valid_uid = {uid}
mail_plugins = $mail_plugins quota

passdb {{
  driver = passwd-file
  args = scheme=SHA512-CRYPT username_format=%u {DOVECOT_DIR}/users
}}

userdb {{
  driver = passwd-file
  args = username_format=%u {DOVECOT_DIR}/users
}}

protocol imap {{
  mail_plugins = $mail_plugins imap_quota
}}

protocol lmtp {{
  auth_username_format = %Lu
  mail_plugins = $mail_plugins sieve
}}

plugin {{
  sieve = ~/.dovecot.sieve
  sieve_dir = ~/sieve
  sieve_vacation_check_recipient = no
}}

service lmtp {{
  unix_listener /var/spool/postfix/private/dovecot-lmtp {{
    mode = 0600
    user = postfix
    group = postfix
  }}
}}

service auth {{
  unix_listener /var/spool/postfix/private/auth {{
    mode = 0660
    user = postfix
    group = postfix
  }}
}}
"#,
            uid = VMAIL_UID
        )
    } else {
        format!(
            r#"# Managed by BPanel — virtual mail configuration (Dovecot 2.4+)
mail_driver = maildir
mail_home = /var/vmail/%{{user | domain}}/%{{user | username}}
mail_path = %{{home}}/Maildir
mail_inbox_path = %{{home}}/Maildir
mail_uid = {uid}
mail_gid = {uid}
first_valid_uid = {uid}
sieve_vacation_check_recipient = no

passdb passwd-file {{
  passwd_file_path = {DOVECOT_DIR}/users
  passdb_default_password_scheme = SHA512-CRYPT
}}

userdb passwd-file {{
  passwd_file_path = {DOVECOT_DIR}/users
}}

mail_plugins {{
  quota = yes
}}

protocol imap {{
  mail_plugins {{
    imap_quota = yes
  }}
}}

protocol lmtp {{
  auth_username_format = %{{user | lower}}
  mail_plugins {{
    sieve = yes
  }}
}}

sieve_script personal {{
  driver = file
  path = ~/sieve
  active_path = ~/.dovecot.sieve
}}

service lmtp {{
  unix_listener /var/spool/postfix/private/dovecot-lmtp {{
    mode = 0600
    user = postfix
    group = postfix
  }}
}}

service auth {{
  unix_listener /var/spool/postfix/private/auth {{
    mode = 0660
    user = postfix
    group = postfix
  }}
}}
"#,
            uid = VMAIL_UID
        )
    };

    util::write_atomic(
        &PathBuf::from("/etc/dovecot/conf.d/99-bpanel.conf"),
        dovecot_conf.as_bytes(),
        0o644,
    )
    .await?;

    let check = util::run("dovecot", ["-n"]).await?;
    if !check.status.success() {
        return Err(AgentError::bad_request(
            "dovecot_config_invalid",
            util::truncate(
                &format!(
                    "{}{}",
                    String::from_utf8_lossy(&check.stdout),
                    String::from_utf8_lossy(&check.stderr)
                ),
                1200,
            ),
        ));
    }
    let postfix_check = util::run("postfix", ["check"]).await?;
    if !postfix_check.status.success() {
        return Err(AgentError::internal(format!(
            "postfix check failed: {}",
            util::truncate(String::from_utf8_lossy(&postfix_check.stderr).trim(), 500)
        )));
    }
    let _ = util::run("systemctl", ["reload", "postfix"]).await;
    let _ = util::run("systemctl", ["restart", "dovecot"]).await;
    Ok((mailboxes.len(), aliases.len()))
}

pub async fn domain_sync(state: &AppState, params: Value) -> AgentResult<Value> {
    let _ = state;
    util::require_root()?;
    require_mail()?;
    let domain = util::validate_domain(&util::str_param(&params, "domain")?)?;
    ensure_vmail().await?;
    let mut accounts = Vec::new();
    if let Some(arr) = params.get("accounts").and_then(|v| v.as_array()) {
        for account in arr {
            let email =
                util::validate_email(account.get("email").and_then(|v| v.as_str()).unwrap_or(""))?;
            if !email.ends_with(&format!("@{domain}")) {
                return Err(AgentError::bad_request(
                    "invalid_email",
                    "Mailbox does not belong to this domain",
                ));
            }
            let password = account
                .get("password")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if password.len() < 8 || password.len() > 200 {
                return Err(AgentError::bad_request(
                    "invalid_password",
                    "Mailbox password is too short",
                ));
            }
            let quota = account
                .get("quota_mb")
                .and_then(|v| v.as_u64())
                .unwrap_or(1024)
                .clamp(0, 1_000_000) as u32;
            accounts.push(MailAccountState {
                email,
                password_hash: hash_password(password).await?,
                quota_mb: quota,
            });
        }
    }
    let mut aliases = Vec::new();
    if let Some(arr) = params.get("aliases").and_then(|v| v.as_array()) {
        for alias in arr {
            let source = alias
                .get("source")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase();
            let destination = alias
                .get("destination")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase();
            if source.is_empty()
                || destination.is_empty()
                || source.chars().any(|c| c.is_control() || c == ' ')
                || destination.chars().any(|c| c.is_control() || c == ' ')
                || source.contains([':', '<', '>', '"'])
                || destination.contains([':', '<', '>', '"'])
            {
                return Err(AgentError::bad_request(
                    "invalid_alias",
                    "Alias source and destination are required",
                ));
            }
            let source = if source.contains('@') {
                source
            } else {
                format!("{source}@{domain}")
            };
            aliases.push(AliasState {
                source,
                destination,
            });
        }
    }
    let catch_all = params
        .get("catch_all")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty());
    if let Some(target) = &catch_all {
        // A newline here would inject additional Postfix alias/transport lines.
        if target.chars().any(|c| c.is_control() || c == ' ')
            || target.contains([':', '<', '>', '"'])
        {
            return Err(AgentError::bad_request(
                "invalid_alias",
                "Catch-all destination is not a valid address",
            ));
        }
    }
    let routing = match params
        .get("routing")
        .and_then(|v| v.as_str())
        .unwrap_or("local")
    {
        "local" => "local".to_string(),
        "remote" => "remote".to_string(),
        _ => {
            return Err(AgentError::bad_request(
                "invalid_routing",
                "Routing must be local or remote",
            ))
        }
    };
    let remote_host = if routing == "remote" {
        let host = params
            .get("remote_host")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if host.is_empty()
            || host.len() > 253
            || !host
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || ".-:".contains(c))
        {
            return Err(AgentError::bad_request(
                "invalid_remote_host",
                "A valid remote mail host is required",
            ));
        }
        Some(host)
    } else {
        None
    };
    let state_doc = DomainState {
        domain: domain.clone(),
        catch_all,
        routing,
        remote_host,
        accounts,
        aliases,
        updated_at: util::iso_now(),
    };
    tokio::fs::create_dir_all(MAIL_STATE).await?;
    util::write_atomic(
        &state_path(&domain),
        serde_json::to_vec_pretty(&state_doc).unwrap(),
        0o600,
    )
    .await?;
    let (mailboxes, aliases_count) = write_global_config().await?;
    Ok(
        json!({ "domain": domain, "accounts": state_doc.accounts.len(), "aliases": aliases_count, "mailboxes_total": mailboxes }),
    )
}

pub async fn domain_delete(state: &AppState, params: Value) -> AgentResult<Value> {
    let _ = state;
    util::require_root()?;
    let domain = util::validate_domain(&util::str_param(&params, "domain")?)?;
    let _ = tokio::fs::remove_file(state_path(&domain)).await;
    let remove_data = params
        .get("remove_data")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    if remove_data {
        let _ = tokio::fs::remove_dir_all(format!("/var/vmail/{domain}")).await;
    }
    let (mailboxes, _) = write_global_config().await?;
    Ok(json!({ "deleted": true, "domain": domain, "mailboxes_total": mailboxes }))
}

#[derive(Debug, Deserialize, Default)]
struct SieveRule {
    #[serde(default)]
    field: String,
    #[serde(default)]
    op: String,
    #[serde(default)]
    value: String,
}

#[derive(Debug, Deserialize, Default)]
struct SieveFilter {
    #[serde(default)]
    name: String,
    #[serde(default)]
    rules: Vec<SieveRule>,
    #[serde(default)]
    action: String,
    #[serde(default)]
    action_value: Option<String>,
    #[serde(default = "default_enabled")]
    enabled: bool,
}
fn default_enabled() -> bool {
    true
}

#[derive(Debug, Deserialize, Default)]
struct Autoresponder {
    #[serde(default)]
    subject: String,
    #[serde(default)]
    body: String,
}

fn sieve_str(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\r', "")
        .replace('\n', "\\n")
}

fn sieve_condition(rule: &SieveRule) -> AgentResult<String> {
    let field = rule.field.trim().to_ascii_lowercase();
    let value = sieve_str(rule.value.trim());
    if value.is_empty() {
        return Err(AgentError::bad_request(
            "invalid_filter",
            "Filter value cannot be empty",
        ));
    }
    let negation = rule.op == "not_contains";
    let test = match rule.op.as_str() {
        "contains" | "not_contains" => "contains",
        "is" => "is",
        "matches" => "matches",
        _ => {
            return Err(AgentError::bad_request(
                "invalid_filter",
                "Unsupported filter comparison",
            ))
        }
    };
    let base = match field.as_str() {
        "subject" | "from" | "to" | "cc" | "reply-to" | "list-id" | "x-spam-flag" => {
            if matches!(field.as_str(), "from" | "to" | "cc") {
                format!("address :{test} \"{field}\" \"{value}\"")
            } else {
                format!("header :{test} \"{field}\" \"{value}\"")
            }
        }
        "body" => format!("body :text :{test} \"{value}\""),
        _ => {
            return Err(AgentError::bad_request(
                "invalid_filter",
                "Unsupported filter field",
            ))
        }
    };
    if negation {
        Ok(format!("not {base}"))
    } else {
        Ok(base)
    }
}

fn build_sieve(
    email: &str,
    autoresponder: Option<&Autoresponder>,
    filters: &[SieveFilter],
) -> AgentResult<String> {
    let mut requires: Vec<&str> = Vec::new();
    let mut body = String::new();
    for filter in filters.iter().filter(|f| f.enabled) {
        if filter.rules.is_empty() {
            continue;
        }
        let mut conditions = Vec::new();
        for rule in &filter.rules {
            if rule.field.eq_ignore_ascii_case("body") {
                requires.push("body");
            }
            conditions.push(sieve_condition(rule)?);
        }
        let condition = if conditions.len() == 1 {
            conditions[0].clone()
        } else {
            format!("allof ({})", conditions.join(", "))
        };
        let action = filter.action.as_str();
        let action_value = filter.action_value.clone().unwrap_or_default();
        let mut block = format!("if {condition} {{\n");
        match action {
            "move" => {
                requires.push("fileinto");
                requires.push("mailbox");
                let folder = action_value.trim();
                if folder.is_empty()
                    || folder.len() > 100
                    || folder
                        .chars()
                        .any(|c| c.is_control() || c == '"' || c == '\\')
                {
                    return Err(AgentError::bad_request(
                        "invalid_filter",
                        "Filter folder is invalid",
                    ));
                }
                block.push_str(&format!(
                    "  fileinto :create \"{}\";\n  stop;\n",
                    sieve_str(folder)
                ));
            }
            "copy" => {
                requires.push("fileinto");
                requires.push("mailbox");
                block.push_str(&format!(
                    "  fileinto :create \"{}\";\n",
                    sieve_str(action_value.trim())
                ));
            }
            "redirect" => {
                let to = util::validate_email(&action_value)?;
                requires.push("redirect");
                block.push_str(&format!("  redirect \"{}\";\n  stop;\n", sieve_str(&to)));
            }
            "discard" => block.push_str("  discard;\n  stop;\n"),
            "mark_read" => {
                requires.push("imap4flags");
                block.push_str("  addflag \"\\\\Seen\";\n");
            }
            "keep" => block.push_str("  keep;\n"),
            _ => {
                return Err(AgentError::bad_request(
                    "invalid_filter",
                    "Unsupported filter action",
                ))
            }
        }
        block.push_str("}\n");
        body.push_str(&block);
    }
    if let Some(ar) = autoresponder {
        if !ar.subject.trim().is_empty() || !ar.body.trim().is_empty() {
            requires.push("vacation");
            let subject = if ar.subject.trim().is_empty() {
                "Out of office".to_string()
            } else {
                ar.subject.trim().to_string()
            };
            body.push_str(&format!(
                "vacation :days 1 :subject \"{}\" :addresses [\"{}\"] \"{}\";\n",
                sieve_str(&subject),
                sieve_str(email),
                sieve_str(&ar.body)
            ));
        }
    }
    requires.sort_unstable();
    requires.dedup();
    let mut script = String::new();
    if !requires.is_empty() {
        script.push_str(&format!(
            "require [{}];\n",
            requires
                .iter()
                .map(|r| format!("\"{r}\""))
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    script.push_str(&body);
    Ok(script)
}

pub async fn sieve_sync(state: &AppState, params: Value) -> AgentResult<Value> {
    let _ = state;
    util::require_root()?;
    require_mail()?;
    let domain = util::validate_domain(&util::str_param(&params, "domain")?)?;
    let email = util::validate_email(&util::str_param(&params, "email")?)?;
    if !email.ends_with(&format!("@{domain}")) {
        return Err(AgentError::bad_request(
            "invalid_email",
            "Mailbox does not belong to this domain",
        ));
    }
    let Some((local, _)) = email.split_once('@') else {
        return Err(AgentError::bad_request("invalid_email", "Invalid mailbox"));
    };
    let autoresponder: Option<Autoresponder> = params
        .get("autoresponder")
        .cloned()
        .filter(|v| !v.is_null())
        .map(serde_json::from_value)
        .transpose()
        .map_err(|e| {
            AgentError::bad_request(
                "invalid_autoresponder",
                format!("Invalid autoresponder: {e}"),
            )
        })?;
    let filters: Vec<SieveFilter> = params
        .get("filters")
        .cloned()
        .unwrap_or_else(|| json!([]))
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .take(100)
        .map(serde_json::from_value)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| AgentError::bad_request("invalid_filter", format!("Invalid filter: {e}")))?;

    let script = build_sieve(&email, autoresponder.as_ref(), &filters)?;
    let home = PathBuf::from(format!("/var/vmail/{domain}/{local}"));
    let sieve_dir = home.join("sieve");
    let active = home.join(".dovecot.sieve");
    let script_path = sieve_dir.join("bpanel.sieve");
    let empty = script.trim().is_empty();
    if empty {
        let _ = tokio::fs::remove_file(&active).await;
        let _ = tokio::fs::remove_file(&script_path).await;
        return Ok(json!({ "enabled": false, "email": email }));
    }
    tokio::fs::create_dir_all(&sieve_dir)
        .await
        .map_err(util::friendly_io)?;
    util::write_atomic(&script_path, script.as_bytes(), 0o600).await?;
    util::set_owner(&sieve_dir, VMAIL_UID, VMAIL_UID)?;
    util::set_owner(&script_path, VMAIL_UID, VMAIL_UID)?;
    let _ = tokio::fs::remove_file(&active).await;
    std::os::unix::fs::symlink("sieve/bpanel.sieve", &active)
        .map_err(|e| AgentError::internal(format!("Could not activate sieve script: {e}")))?;
    let active_str = active.to_string_lossy().to_string();
    let _ = util::run("chown", ["-h", "vmail:vmail", active_str.as_str()]).await;
    let script_str = script_path.to_string_lossy().to_string();
    let compiled = util::run(
        "runuser",
        ["-u", "vmail", "--", "sievec", script_str.as_str()],
    )
    .await?;
    if !compiled.status.success() {
        return Err(AgentError::bad_request(
            "sieve_invalid",
            util::truncate(
                &format!(
                    "{}{}",
                    String::from_utf8_lossy(&compiled.stdout),
                    String::from_utf8_lossy(&compiled.stderr)
                ),
                900,
            ),
        ));
    }
    Ok(
        json!({ "enabled": true, "email": email, "filters": filters.iter().filter(|f| f.enabled).count(), "autoresponder": autoresponder.is_some(), "bytes": script.len() }),
    )
}

pub async fn queue_list(_state: &AppState) -> AgentResult<Value> {
    require_mail()?;
    let out = util::run("postqueue", ["-p"]).await?;
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    let count = text
        .lines()
        .find(|l| l.contains("Requests"))
        .and_then(|l| l.split_whitespace().next())
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    Ok(json!({ "count": count, "raw": util::truncate(&text, 100_000) }))
}

pub async fn queue_action(_state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let action = util::str_param(&params, "action")?;
    match action.as_str() {
        "flush" => {
            util::run_ok("postqueue", ["-f"]).await?;
        }
        "requeue" => {
            util::run_ok("postsuper", ["-r", "ALL"]).await?;
        }
        "delete_all" => {
            if params.get("confirm").and_then(|v| v.as_str()) != Some("delete") {
                return Err(AgentError::bad_request(
                    "confirmation_required",
                    "Send confirm=delete to purge the mail queue",
                ));
            }
            util::run_ok("postsuper", ["-d", "ALL"]).await?;
        }
        _ => {
            return Err(AgentError::bad_request(
                "invalid_action",
                "Use flush, requeue or delete_all",
            ))
        }
    }
    Ok(json!({ "action": action, "done": true }))
}

pub async fn dkim_generate(state: &AppState, params: Value) -> AgentResult<Value> {
    let _ = state;
    util::require_root()?;
    let domain = util::validate_domain(&util::str_param(&params, "domain")?)?;
    let selector = params
        .get("selector")
        .and_then(|v| v.as_str())
        .unwrap_or("default");
    if !selector
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-')
        || selector.len() > 63
    {
        return Err(AgentError::bad_request(
            "invalid_selector",
            "Invalid DKIM selector",
        ));
    }
    let dir = PathBuf::from("/etc/bpanel/dkim");
    tokio::fs::create_dir_all(&dir).await?;
    let key = dir.join(format!("{domain}.{selector}.key"));
    let pubkey = dir.join(format!("{domain}.{selector}.pub"));
    let out = util::run(
        "openssl",
        ["genrsa", "-out", key.to_string_lossy().as_ref(), "2048"],
    )
    .await?;
    if !out.status.success() {
        return Err(AgentError::internal("Could not generate the DKIM key"));
    }
    let out = util::run(
        "openssl",
        [
            "rsa",
            "-in",
            key.to_string_lossy().as_ref(),
            "-pubout",
            "-out",
            pubkey.to_string_lossy().as_ref(),
        ],
    )
    .await?;
    if !out.status.success() {
        return Err(AgentError::internal("Could not derive the DKIM public key"));
    }
    let pem = tokio::fs::read_to_string(&pubkey)
        .await
        .map_err(util::friendly_io)?;
    let body: String = pem
        .lines()
        .filter(|l| !l.starts_with("-----"))
        .collect::<Vec<_>>()
        .join("");
    let txt = format!("v=DKIM1; k=rsa; p={body}");
    Ok(
        json!({ "domain": domain, "selector": selector, "record_name": format!("{selector}._domainkey.{domain}"), "record_value": txt, "private_key": key }),
    )
}
