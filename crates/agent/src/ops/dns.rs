use std::net::{Ipv4Addr, Ipv6Addr};
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::error::{AgentError, AgentResult};
use crate::util;
use crate::AppState;

const ZONE_DIR: &str = "/etc/bind/zones";
const CONF_FILE: &str = "/etc/bind/named.conf.bpanel";
const LOCAL_CONF: &str = "/etc/bind/named.conf.local";

fn zone_path(name: &str) -> PathBuf {
    PathBuf::from(ZONE_DIR).join(format!("db.{name}"))
}

fn state_dir(state: &AppState) -> PathBuf {
    state.config.state_dir.join("dns").join("zones")
}

fn require_bind() -> AgentResult<()> {
    if !util::command_exists("named-checkzone") || !util::command_exists("named-checkconf") {
        return Err(AgentError::unsupported(
            "BIND is not installed on this node",
        ));
    }
    Ok(())
}

fn validate_record_name(name: &str) -> AgentResult<String> {
    let n = name.trim();
    if n == "@" || n == "*" {
        return Ok(n.into());
    }
    if n.is_empty() || n.len() > 253 || n.contains(' ') || n.contains('\n') || n.contains(';') {
        return Err(AgentError::bad_request(
            "invalid_record",
            "Invalid record name",
        ));
    }
    if !n
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' || c == '*')
    {
        return Err(AgentError::bad_request(
            "invalid_record",
            "Record name contains invalid characters",
        ));
    }
    Ok(n.trim_end_matches('.').to_string())
}

fn validate_content(rtype: &str, content: &str) -> AgentResult<String> {
    let c = content.trim();
    if c.is_empty() || c.len() > 4096 || c.contains('\n') || c.contains('\r') {
        return Err(AgentError::bad_request(
            "invalid_record",
            "Record content is invalid",
        ));
    }
    if c.contains(';') && !matches!(rtype, "TXT" | "DMARC" | "CAA") {
        return Err(AgentError::bad_request(
            "invalid_record",
            "Record content contains an unexpected comment character",
        ));
    }
    match rtype {
        "A" => {
            c.parse::<Ipv4Addr>().map_err(|_| {
                AgentError::bad_request("invalid_record", "A record must contain an IPv4 address")
            })?;
        }
        "AAAA" => {
            c.parse::<Ipv6Addr>().map_err(|_| {
                AgentError::bad_request(
                    "invalid_record",
                    "AAAA record must contain an IPv6 address",
                )
            })?;
        }
        "CNAME" | "NS" | "PTR" => {
            validate_target(c)?;
        }
        "MX" => {
            validate_target(c)?;
        }
        "SRV" => {
            let parts: Vec<&str> = c.split_whitespace().collect();
            if parts.len() != 4 || parts[..3].iter().any(|p| p.parse::<u16>().is_err()) {
                return Err(AgentError::bad_request(
                    "invalid_record",
                    "SRV content must be: priority weight port target",
                ));
            }
            validate_target(parts[3])?;
        }
        "CAA" => {
            if !(c.starts_with("0 ") || c.starts_with("128 ")) {
                return Err(AgentError::bad_request(
                    "invalid_record",
                    "CAA content must start with a flag",
                ));
            }
        }
        "TXT" | "DMARC" => {
            if c.contains('"') {
                return Err(AgentError::bad_request(
                    "invalid_record",
                    "TXT content may not contain double quotes",
                ));
            }
        }
        "SOA" => {
            return Err(AgentError::bad_request(
                "invalid_record",
                "SOA records are generated automatically",
            ));
        }
        _ => {
            return Err(AgentError::bad_request(
                "invalid_record",
                "Unsupported record type",
            ))
        }
    }
    Ok(c.to_string())
}

fn validate_target(value: &str) -> AgentResult<()> {
    let target = value.trim_end_matches('.');
    if target.is_empty() || target.len() > 253 {
        return Err(AgentError::bad_request(
            "invalid_record",
            "Target hostname is invalid",
        ));
    }
    if !target
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' || c == '*')
    {
        return Err(AgentError::bad_request(
            "invalid_record",
            "Target hostname contains invalid characters",
        ));
    }
    Ok(())
}

fn render_zone(name: &str, ttl: u32, records: &[Value]) -> AgentResult<String> {
    let mut out = String::new();
    let soa_name = records
        .iter()
        .find(|r| {
            r["type"] == "NS"
                && r["enabled"].as_bool() != Some(false)
                && r["content"]
                    .as_str()
                    .is_some_and(|value| !value.trim().is_empty())
        })
        .and_then(|r| r["content"].as_str())
        .map(|value| ensure_dot(value, "NS"))
        .unwrap_or_else(|| format!("ns1.{name}."));
    out.push_str(&format!(
        "$TTL {ttl}\n@ IN SOA {soa_name} hostmaster.{name}. (\n"
    ));
    out.push_str(&format!("  {} ; serial\n  3600 ; refresh\n  1800 ; retry\n  1209600 ; expire\n  86400 ; minimum\n)\n", chrono::Utc::now().timestamp()));
    if !records.iter().any(|r| r["type"] == "NS") {
        out.push_str(&format!("@ IN NS ns1.{name}.\n"));
    }
    for rec in records {
        let rtype = rec["type"].as_str().unwrap_or("");
        let rname = rec["name"].as_str().unwrap_or("@");
        let content = rec["content"].as_str().unwrap_or("");
        let ttl = rec["ttl"].as_u64().unwrap_or(ttl as u64);
        let priority = rec["priority"].as_u64();
        if rec["enabled"].as_bool() == Some(false) {
            continue;
        }
        let rendered = match rtype {
            "A" | "AAAA" | "CNAME" | "NS" | "PTR" => {
                format!("{rname} {ttl} IN {rtype} {}", ensure_dot(content, rtype))
            }
            "MX" => format!(
                "{rname} {ttl} IN MX {} {}",
                priority.unwrap_or(10),
                ensure_dot(content, rtype)
            ),
            "TXT" | "DMARC" => format!(
                "{rname} {ttl} IN TXT \"{}\"",
                content.replace('\\', "\\\\").replace('"', "'")
            ),
            "SRV" => format!("{rname} {ttl} IN SRV {content}"),
            "CAA" => format!("{rname} {ttl} IN CAA {content}"),
            _ => continue,
        };
        out.push_str(&rendered);
        out.push('\n');
    }
    Ok(out)
}

fn ensure_dot(content: &str, rtype: &str) -> String {
    match rtype {
        "CNAME" | "NS" | "PTR" | "MX" => {
            if content.ends_with('.') {
                content.to_string()
            } else {
                format!("{content}.")
            }
        }
        _ => content.to_string(),
    }
}

pub async fn zone_sync(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    require_bind()?;
    let name = util::validate_domain(&util::str_param(&params, "name")?)?;
    if name.starts_with("*.") {
        return Err(AgentError::bad_request(
            "invalid_zone",
            "Zone names cannot be wildcards",
        ));
    }
    let ttl = params
        .get("ttl")
        .and_then(|v| v.as_u64())
        .unwrap_or(14400)
        .clamp(60, 604800) as u32;
    let records = params
        .get("records")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let mut sanitized = Vec::new();
    for rec in &records {
        let rtype = rec["type"].as_str().unwrap_or("").to_ascii_uppercase();
        if rtype == "SOA" {
            continue;
        }
        let rname = validate_record_name(rec["name"].as_str().unwrap_or("@"))?;
        let content = validate_content(&rtype, rec["content"].as_str().unwrap_or(""))?;
        sanitized.push(json!({
            "name": rname,
            "type": rtype,
            "content": content,
            "ttl": rec["ttl"].as_u64().unwrap_or(ttl as u64),
            "priority": rec["priority"].as_u64(),
            "enabled": rec["enabled"].as_bool().unwrap_or(true),
        }));
    }
    let zone_text = render_zone(&name, ttl, &sanitized)?;
    tokio::fs::create_dir_all(ZONE_DIR).await?;
    let path = zone_path(&name);
    util::write_atomic(&path, zone_text.as_bytes(), 0o644).await?;
    if let Ok(meta) = std::fs::metadata("/etc/bind") {
        use std::os::unix::fs::MetadataExt;
        let _ = util::set_owner(Path::new(ZONE_DIR), meta.uid(), meta.gid());
        let _ = util::set_owner(&path, meta.uid(), meta.gid());
    }

    let check = util::run(
        "named-checkzone",
        [name.as_str(), path.to_string_lossy().as_ref()],
    )
    .await?;
    if !check.status.success() {
        let msg = util::truncate(
            &format!(
                "{}{}",
                String::from_utf8_lossy(&check.stdout),
                String::from_utf8_lossy(&check.stderr)
            ),
            900,
        );
        return Err(AgentError::bad_request("zone_invalid", msg));
    }

    let sdir = state_dir(state);
    tokio::fs::create_dir_all(&sdir).await?;
    let store_path = sdir.join(format!("{name}.json"));
    let dnssec = tokio::fs::read(&store_path)
        .await
        .ok()
        .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok())
        .and_then(|v| v.get("dnssec").and_then(|d| d.as_bool()))
        .unwrap_or(false);
    let store = json!({ "name": name, "ttl": ttl, "records": sanitized, "dnssec": dnssec, "updated_at": util::iso_now() });
    util::write_atomic(
        &store_path,
        serde_json::to_vec_pretty(&store).unwrap(),
        0o600,
    )
    .await?;
    write_named_conf(state).await?;
    reload_bind().await?;
    Ok(
        json!({ "zone": name, "serial": chrono::Utc::now().timestamp(), "records": sanitized.len() }),
    )
}

async fn write_named_conf(state: &AppState) -> AgentResult<()> {
    let sdir = state_dir(state);
    let mut entries = Vec::new();
    if let Ok(mut rd) = tokio::fs::read_dir(&sdir).await {
        while let Ok(Some(entry)) = rd.next_entry().await {
            if entry.path().extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let Ok(raw) = tokio::fs::read(entry.path()).await else {
                continue;
            };
            let Ok(v) = serde_json::from_slice::<Value>(&raw) else {
                continue;
            };
            if let Some(zone) = v["name"].as_str() {
                let dnssec = v["dnssec"].as_bool().unwrap_or(false);
                if dnssec {
                    entries.push(format!(
                        "zone \"{zone}\" {{ type master; file \"{}\"; key-directory \"/etc/bind/keys/{zone}\"; dnssec-policy default; inline-signing yes; }};\n",
                        zone_path(zone).to_string_lossy()
                    ));
                } else {
                    entries.push(format!(
                        "zone \"{zone}\" {{ type master; file \"{}\"; }};\n",
                        zone_path(zone).to_string_lossy()
                    ));
                }
            }
        }
    }
    entries.sort();
    let header = "# Managed by BPanel — do not edit by hand\n";
    util::write_atomic(
        Path::new(CONF_FILE),
        format!("{header}{}", entries.join("")).as_bytes(),
        0o644,
    )
    .await?;

    let local = tokio::fs::read_to_string(LOCAL_CONF)
        .await
        .unwrap_or_default();
    let include = format!("include \"{CONF_FILE}\";");
    if !local.contains(&include) {
        let mut new = local;
        if !new.ends_with('\n') {
            new.push('\n');
        }
        new.push_str(&format!("\n// BPanel managed zones\n{include}\n"));
        util::write_atomic(Path::new(LOCAL_CONF), new.as_bytes(), 0o644).await?;
    }
    let check = util::run("named-checkconf", Vec::<String>::new()).await?;
    if !check.status.success() {
        return Err(AgentError::internal(format!(
            "named-checkconf failed: {}",
            util::truncate(String::from_utf8_lossy(&check.stderr).trim(), 600)
        )));
    }
    Ok(())
}

async fn reload_bind() -> AgentResult<()> {
    if util::command_exists("rndc") {
        let out = util::run("rndc", ["reload"]).await?;
        if out.status.success() {
            return Ok(());
        }
    }
    util::run_ok("systemctl", ["reload-or-restart", "named"])
        .await
        .map(|_| ())
}

pub async fn zone_delete(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    require_bind()?;
    let name = util::validate_domain(&util::str_param(&params, "name")?)?;
    let _ = tokio::fs::remove_file(zone_path(&name)).await;
    let _ = tokio::fs::remove_file(state_dir(state).join(format!("{name}.json"))).await;
    write_named_conf(state).await?;
    reload_bind().await?;
    Ok(json!({ "deleted": true, "zone": name }))
}

async fn ensure_dnssec_apparmor() -> AgentResult<()> {
    let local = Path::new("/etc/apparmor.d/local/usr.sbin.named");
    if !local.exists() {
        return Ok(());
    }
    let raw = tokio::fs::read_to_string(local).await.unwrap_or_default();
    if !raw.contains("/etc/bind/keys/**") {
        let mut next = raw;
        if !next.ends_with('\n') {
            next.push('\n');
        }
        next.push_str(
            "# BPanel DNSSEC key storage\n/etc/bind/zones/** rw,\n/etc/bind/keys/** rw,\n",
        );
        util::write_atomic(local, next.as_bytes(), 0o644).await?;
        let _ = util::run("apparmor_parser", ["-r", "/etc/apparmor.d/usr.sbin.named"]).await;
    }
    Ok(())
}

pub async fn dnssec(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    require_bind()?;
    let name = util::validate_domain(&util::str_param(&params, "name")?)?;
    let enabled = params
        .get("enabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let sdir = state_dir(state);
    let store_path = sdir.join(format!("{name}.json"));
    let raw = tokio::fs::read(&store_path)
        .await
        .map_err(|_| AgentError::not_found("DNS zone not found"))?;
    let mut store: Value = serde_json::from_slice(&raw)
        .map_err(|_| AgentError::internal("DNS zone state is corrupt"))?;
    let key_dir = PathBuf::from("/etc/bind/keys").join(&name);
    if enabled {
        tokio::fs::create_dir_all(&key_dir)
            .await
            .map_err(util::friendly_io)?;
        if let Ok(meta) = std::fs::metadata("/etc/bind") {
            use std::os::unix::fs::MetadataExt;
            use std::os::unix::fs::PermissionsExt;
            let _ = util::set_owner(&key_dir, meta.uid(), meta.gid());
            let _ = std::fs::set_permissions(&key_dir, std::fs::Permissions::from_mode(0o770));
            let _ = std::fs::set_permissions(
                Path::new(ZONE_DIR),
                std::fs::Permissions::from_mode(0o775),
            );
            let _ = util::set_owner(Path::new(ZONE_DIR), meta.uid(), meta.gid());
        }
    }
    store["dnssec"] = json!(enabled);
    store["updated_at"] = json!(util::iso_now());
    util::write_atomic(
        &store_path,
        serde_json::to_vec_pretty(&store).unwrap(),
        0o600,
    )
    .await?;
    if enabled {
        ensure_dnssec_apparmor().await?;
    }
    write_named_conf(state).await?;
    if enabled {
        let _ = util::run("rndc", ["signing", "-list", name.as_str()]).await;
    } else {
        let _ = tokio::fs::remove_dir_all(&key_dir).await;
    }
    reload_bind().await?;
    Ok(
        json!({ "name": name, "dnssec": enabled, "key_directory": if enabled { Some(key_dir.to_string_lossy().to_string()) } else { None } }),
    )
}

pub async fn check(state: &AppState, params: Value) -> AgentResult<Value> {
    let _ = state;
    let name = util::validate_domain(&util::str_param(&params, "name")?)?;
    let path = zone_path(&name);
    if !path.exists() {
        return Err(AgentError::not_found("Zone file not found"));
    }
    let out = util::run(
        "named-checkzone",
        [name.as_str(), path.to_string_lossy().as_ref()],
    )
    .await?;
    Ok(json!({
        "zone": name,
        "ok": out.status.success(),
        "output": util::truncate(&format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)), 1500),
    }))
}

pub async fn list(state: &AppState) -> AgentResult<Value> {
    let sdir = state_dir(state);
    let mut items = Vec::new();
    if let Ok(mut rd) = tokio::fs::read_dir(&sdir).await {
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
