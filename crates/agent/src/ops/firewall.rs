use std::net::IpAddr;

use serde_json::{json, Value};

use crate::error::{AgentError, AgentResult};
use crate::util;

const TABLE: &str = "inet bpanel";

fn require_nft() -> AgentResult<()> {
    if !util::command_exists("nft") {
        return Err(AgentError::unsupported(
            "nftables is not installed on this node",
        ));
    }
    Ok(())
}

async fn ensure_table() -> AgentResult<()> {
    let script = r#"add table inet bpanel
add set inet bpanel blocked4 { type ipv4_addr; flags interval; }
add set inet bpanel blocked6 { type ipv6_addr; flags interval; }
add chain inet bpanel input { type filter hook input priority filter - 10; policy accept; }
add rule inet bpanel input ip saddr @blocked4 drop
add rule inet bpanel input ip6 saddr @blocked6 drop
"#;
    let _ = util::run_stdin("nft", ["-f", "-"], script).await;
    Ok(())
}

pub async fn block(_state: &crate::AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    require_nft()?;
    ensure_table().await?;
    let ip: IpAddr = util::str_param(&params, "ip")?
        .parse()
        .map_err(|_| AgentError::bad_request("invalid_ip", "Invalid IP address"))?;
    let set = if ip.is_ipv4() { "blocked4" } else { "blocked6" };
    util::run_ok(
        "nft",
        [
            "add",
            "element",
            "inet",
            "bpanel",
            set,
            &format!("{{ {ip} }}"),
        ],
    )
    .await?;
    Ok(json!({ "blocked": true, "ip": ip }))
}

pub async fn unblock(_state: &crate::AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    require_nft()?;
    let ip: IpAddr = util::str_param(&params, "ip")?
        .parse()
        .map_err(|_| AgentError::bad_request("invalid_ip", "Invalid IP address"))?;
    let set = if ip.is_ipv4() { "blocked4" } else { "blocked6" };
    util::run_ok(
        "nft",
        [
            "delete",
            "element",
            "inet",
            "bpanel",
            set,
            &format!("{{ {ip} }}"),
        ],
    )
    .await?;
    Ok(json!({ "blocked": false, "ip": ip }))
}

pub async fn list(_state: &crate::AppState) -> AgentResult<Value> {
    require_nft()?;
    let mut items = Vec::new();
    for set in ["blocked4", "blocked6"] {
        let out = util::run("nft", ["list", "set", "inet", "bpanel", set]).await;
        if let Ok(out) = out {
            if !out.status.success() {
                continue;
            }
            let text = String::from_utf8_lossy(&out.stdout);
            if let Some(elements) = text.split("elements = {").nth(1) {
                let list = elements.split('}').next().unwrap_or("");
                for part in list.split(',') {
                    let ip = part.trim();
                    if !ip.is_empty() {
                        items.push(ip.to_string());
                    }
                }
            }
        }
    }
    Ok(json!({ "items": items, "table": TABLE }))
}

pub async fn flush(_state: &crate::AppState) -> AgentResult<Value> {
    util::require_root()?;
    require_nft()?;
    let _ = util::run("nft", ["flush", "set", "inet", "bpanel", "blocked4"]).await;
    let _ = util::run("nft", ["flush", "set", "inet", "bpanel", "blocked6"]).await;
    Ok(json!({ "flushed": true }))
}
