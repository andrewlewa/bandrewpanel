use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    error::{AgentError, AgentResult},
    AppState,
};

pub mod apps;
pub mod backups;
pub mod cron;
pub mod databases;
pub mod dns;
pub mod files;
pub mod firewall;
pub mod ftp;
pub mod git;
pub mod htaccess;
pub mod htaccess_apply;
pub mod mail;
pub mod ols;
pub mod pma;
pub mod sites;
pub mod system;
pub mod users;
pub mod wp;

#[derive(Debug, Deserialize)]
pub struct OpRequest {
    pub op: String,
    #[serde(default)]
    pub params: Value,
}

pub async fn dispatch(state: &AppState, op: &str, params: Value) -> AgentResult<Value> {
    match op {
        // system
        "system.health" => system::health(state).await,
        "system.info" => system::info(state).await,
        "system.metrics" => system::metrics(state).await,
        "system.processes" => system::processes(state, params).await,
        "system.kill" => system::kill(state, params).await,
        "system.services.list" => system::services_list(state).await,
        "system.services.action" => system::services_action(state, params).await,
        "system.logs.tail" => system::logs_tail(state, params).await,
        "system.packages.search" => system::packages_search(state, params).await,
        "system.packages.install" => system::packages_install(state, params).await,
        "system.packages.remove" => system::packages_remove(state, params).await,
        "system.updates.list" => system::updates_list(state).await,
        "system.updates.apply" => system::updates_apply(state).await,
        "system.reboot" => system::reboot(state, params).await,
        "system.hostname.set" => system::hostname_set(state, params).await,
        "system.time.set" => system::time_set(state, params).await,
        "system.disk.usage" => system::disk_usage(state, params).await,
        "system.password_hash" => system::password_hash(state, params).await,
        "system.exec" => git::exec(state, params).await,

        // users
        "users.create" => users::create(state, params).await,
        "users.delete" => users::delete(state, params).await,
        "users.suspend" => users::suspend(state, params).await,
        "users.unsuspend" => users::unsuspend(state, params).await,
        "users.password" => users::password(state, params).await,
        "users.list" => users::list(state, params).await,
        "users.stats" => users::stats(state, params).await,
        "users.limits.set" => users::limits_set(state, params).await,
        "users.quota.set" => users::quota_set(state, params).await,
        "users.ssh_keys" => users::ssh_keys(state, params).await,

        // files
        "files.list" => files::list(state, params).await,
        "files.stat" => files::stat(state, params).await,
        "files.read" => files::read(state, params).await,
        "files.write" => files::write(state, params).await,
        "files.mkdir" => files::mkdir(state, params).await,
        "files.rename" => files::rename(state, params).await,
        "files.copy" => files::copy(state, params).await,
        "files.delete" => files::delete(state, params).await,
        "files.chmod" => files::chmod(state, params).await,
        "files.compress" => files::compress(state, params).await,
        "files.extract" => files::extract(state, params).await,
        "files.trash.list" => files::trash_list(state, params).await,
        "files.trash.restore" => files::trash_restore(state, params).await,
        "files.trash.empty" => files::trash_empty(state, params).await,
        "files.disk_usage" => files::disk_usage(state, params).await,
        "files.search" => files::search(state, params).await,

        // dns
        "dns.zone.sync" => dns::zone_sync(state, params).await,
        "dns.zone.delete" => dns::zone_delete(state, params).await,
        "dns.zone.check" => dns::check(state, params).await,
        "dns.dnssec" => dns::dnssec(state, params).await,
        "dns.zones.list" => dns::list(state).await,

        // sites
        "sites.create" => sites::create(state, params).await,
        "sites.delete" => sites::delete(state, params).await,
        "sites.suspend" => sites::suspend(state, params).await,
        "sites.unsuspend" => sites::unsuspend(state, params).await,
        "sites.php_version" => sites::php_version(state, params).await,
        "sites.extras.sync" => sites::extras_sync(state, params).await,
        "sites.htaccess.report" => htaccess_apply::report_op(state, params).await,
        "sites.list" => sites::list(state).await,
        "ssl.install" => sites::ssl_install(state, params).await,
        "ssl.selfsigned" => sites::ssl_selfsigned(state, params).await,
        "ssl.status" => sites::ssl_status(state, params).await,
        "ssl.issue" => sites::ssl_issue(state, params).await,

        // databases
        "db.create" => databases::create(state, params).await,
        "db.delete" => databases::delete(state, params).await,
        "db.password" => databases::password(state, params).await,
        "db.list" => databases::list(state, params).await,
        "db.dump" => databases::dump(state, params).await,
        "db.optimize" => databases::optimize(state, params).await,
        "db.user.create" => databases::user_create(state, params).await,
        "db.user.delete" => databases::user_delete(state, params).await,
        "db.remote.add" => databases::remote_add(state, params).await,
        "db.remote.remove" => databases::remote_remove(state, params).await,
        "pma.enable" => pma::enable(state, params).await,
        "pma.status" => pma::status(state, params).await,
        "pma.ticket" => pma::ticket(state, params).await,

        // cron / backups
        "system.security.scan" => system::security_scan(state, params).await,
        "cron.sync" => cron::sync(state, params).await,
        "cron.run" => cron::run(state, params).await,
        "backup.create" => backups::create(state, params).await,
        "backup.restore" => backups::restore(state, params).await,
        "backup.list" => backups::list(state, params).await,
        "backup.delete" => backups::delete(state, params).await,
        "backup.remote.put" => backups::remote_put(state, params).await,

        // mail
        "mail.domain.sync" => mail::domain_sync(state, params).await,
        "mail.domain.delete" => mail::domain_delete(state, params).await,
        "mail.queue.list" => mail::queue_list(state).await,
        "mail.queue.action" => mail::queue_action(state, params).await,
        "mail.dkim.generate" => mail::dkim_generate(state, params).await,
        "mail.sieve.sync" => mail::sieve_sync(state, params).await,

        // ftp / firewall / apps
        "ftp.account.create" => ftp::create(state, params).await,
        "ftp.account.delete" => ftp::delete(state, params).await,
        "ftp.status" => ftp::status().await,
        "firewall.block" => firewall::block(state, params).await,
        "firewall.unblock" => firewall::unblock(state, params).await,
        "firewall.list" => firewall::list(state).await,
        "firewall.flush" => firewall::flush(state).await,
        "apps.create" => apps::create(state, params).await,
        "apps.action" => apps::action(state, params).await,
        "apps.delete" => apps::delete(state, params).await,
        "apps.status" => apps::status(state, params).await,
        "apps.logs" => apps::logs(state, params).await,
        "wp.install" => wp::install(state, params).await,
        "wp.info" => wp::info(state, params).await,
        "wp.action" => wp::action(state, params).await,
        "git.clone" => git::clone(state, params).await,
        "git.sync" => git::sync(state, params).await,
        "git.status" => git::status(state, params).await,
        "git.delete" => git::delete(state, params).await,

        other => Err(AgentError::unsupported(format!(
            "Unknown operation: {other}"
        ))),
    }
}

pub async fn capabilities() -> Vec<(&'static str, bool)> {
    let php_versions = php_versions().await;
    vec![
        ("nginx", util_cmd("nginx")),
        (
            "openlitespeed",
            util_cmd("lswsctrl") || std::path::Path::new("/usr/local/lsws/bin/lswsctrl").exists(),
        ),
        ("php-fpm", !php_versions.is_empty()),
        ("bind", util_cmd("named-checkzone") && util_cmd("rndc")),
        ("postfix", util_cmd("postfix") && util_cmd("postmap")),
        ("dovecot", util_cmd("dovecot")),
        ("postgresql", util_cmd("psql")),
        ("mysql", util_cmd("mysql")),
        ("certbot", util_cmd("certbot")),
        ("nftables", util_cmd("nft")),
        ("quota", quota_enabled()),
        (
            "cgroups2",
            std::path::Path::new("/sys/fs/cgroup/cgroup.controllers").exists(),
        ),
        ("vsftpd", util_cmd("vsftpd")),
        ("clamav", util_cmd("clamscan")),
        ("tar", util_cmd("tar")),
        ("zip", util_cmd("zip") && util_cmd("unzip")),
        ("rsync", util_cmd("rsync")),
        ("openssl", util_cmd("openssl")),
    ]
}

fn util_cmd(name: &str) -> bool {
    crate::util::command_exists(name)
}

fn quota_enabled() -> bool {
    let fstab = std::fs::read_to_string("/etc/fstab").unwrap_or_default();
    fstab.contains("usrquota") || fstab.contains("prjquota") || fstab.contains("quota")
}

pub async fn php_versions() -> Vec<String> {
    let mut versions = Vec::new();
    if let Ok(mut dir) = tokio::fs::read_dir("/etc/php").await {
        while let Ok(Some(entry)) = dir.next_entry().await {
            let name = entry.file_name().to_string_lossy().to_string();
            let is_version = name.split_once('.').is_some_and(|(major, minor)| {
                !major.is_empty()
                    && !minor.is_empty()
                    && major.chars().all(|c| c.is_ascii_digit())
                    && minor.chars().all(|c| c.is_ascii_digit())
            });
            if is_version && entry.path().join("fpm").is_dir() {
                versions.push(name);
            }
        }
    }
    // OpenLiteSpeed nodes install LSPHP as /usr/local/lsws/lsphp83; the
    // panel must still offer those versions even when no PHP-FPM tree exists.
    if let Ok(mut dir) = tokio::fs::read_dir("/usr/local/lsws").await {
        while let Ok(Some(entry)) = dir.next_entry().await {
            let name = entry.file_name().to_string_lossy().to_string();
            let Some(suffix) = name.strip_prefix("lsphp") else {
                continue;
            };
            if suffix.len() < 2 || !suffix.chars().all(|c| c.is_ascii_digit()) {
                continue;
            }
            let bin = entry.path().join("bin/lsphp");
            if !bin.exists() {
                continue;
            }
            let major = &suffix[..1];
            let minor = &suffix[1..];
            versions.push(format!("{major}.{minor}"));
        }
    }
    versions.sort();
    versions.dedup();
    versions.sort_by_key(|version| {
        let mut parts = version
            .split('.')
            .map(|part| part.parse::<u32>().unwrap_or(0));
        (parts.next().unwrap_or(0), parts.next().unwrap_or(0))
    });
    versions.reverse();
    versions
}

pub fn main_php_version(versions: &[String]) -> Option<String> {
    versions.first().cloned()
}

pub fn installed_services() -> Vec<(&'static str, &'static str)> {
    vec![
        ("nginx", "Web server (nginx)"),
        ("lshttpd", "Web server (OpenLiteSpeed)"),
        ("postfix", "SMTP server"),
        ("dovecot", "IMAP/POP3 server"),
        ("named", "DNS server"),
        ("postgresql", "PostgreSQL"),
        ("mariadb", "MariaDB"),
        ("cron", "Cron scheduler"),
        ("ssh", "OpenSSH"),
        ("vsftpd", "FTP server"),
        ("clamav-daemon", "ClamAV"),
        ("redis-server", "Redis"),
    ]
}

pub fn json_metrics(
    cpu_percent: f32,
    mem_used: u64,
    mem_total: u64,
    disk_used: u64,
    disk_total: u64,
    net_rx: u64,
    net_tx: u64,
    loads: (f64, f64, f64),
    processes: usize,
    uptime: u64,
) -> Value {
    json!({
        "cpu_percent": cpu_percent,
        "mem_used_bytes": mem_used,
        "mem_total_bytes": mem_total,
        "disk_used_bytes": disk_used,
        "disk_total_bytes": disk_total,
        "net_rx_bytes": net_rx,
        "net_tx_bytes": net_tx,
        "load1": loads.0,
        "load5": loads.1,
        "load15": loads.2,
        "processes": processes,
        "uptime_seconds": uptime,
    })
}
