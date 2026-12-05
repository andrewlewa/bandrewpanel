# BPanel feature matrix

Legend: **Yes** = implemented and exercised end to end; **Node** = implemented through an agent capability and requires the matching service on the node; **Integration** = the panel stores/controls configuration but the external service (mail filter daemon, website builder, etc.) must be installed; **Admin** = configuration/inventory only, no OS mutation; **Planned** = not implemented yet.

BPanel deliberately avoids copying third-party product names. Optional ecosystems are exposed as neutral integrations.

## Client panel

| Area | Capability | State | Notes |
| --- | --- | --- | --- |
| Dashboard | account/domain/disk/bandwidth/inode/CPU/RAM/process/database/mail stats | Yes | live from node metrics + database |
| Dashboard | notifications, profile, password, language, timezone, contact info | Yes | profile page, settings |
| Dashboard | 2FA, session management | Yes | TOTP + recovery codes, revoke sessions |
| Files | file manager, upload/download/edit/rename/copy/move/delete | Yes | per-account chroot, ownership checks |
| Files | trash, restore, compress/extract, chmod, search | Yes | zip/tar, agent path validation |
| Files | disk usage, image manager/converter/resizer | Node | disk usage yes; image tooling depends on ImageMagick on node |
| Files | FTP accounts/connections, anonymous FTP, Web Disk (WebDAV) | Node | vsftpd managed; WebDAV not bundled |
| Files | backup/backup wizard/restore | Yes | files/full archives, restore from panel |
| Domains | add domain/subdomain/alias, primary domain, document roots | Yes | nginx vhost + DNS zone |
| Domains | redirects, wildcard subdomains, domain routing | Yes | per-domain redirect rules; wildcard aliases supported; safe access/header rules included |
| Files | drag-and-drop, folder upload, bulk delete | Yes | authenticated, account-scoped, protected system folders |
| Domains | DNS zone editor (A/AAAA/CNAME/MX/TXT/SRV/CAA/DMARC), DNSSEC | Yes | BIND validation, DNSSEC policy toggle |
| Domains | propagation/lookup | Yes | resolver check endpoint |
| Websites | deployment, hosting, PHP version, PHP INI | Yes | per-account PHP-FPM pool |
| Websites | WordPress install/update/plugins/staging/clone | Implemented/Partial | install, update, plugin and theme actions; staging clone is not automated |
| Websites | site builder, SEO tools, site quality monitoring | Planned | integration boundary |
| Websites | error pages, MIME types, handlers, directory index | Yes | nginx include per domain |
| Websites | hotlink protection, leech protection | Yes | nginx referer/connection rules |
| Email | create/delete/suspend mailbox, password, quota, webmail access | Yes | Dovecot/Postfix + built-in webmail (read, send, delete, folders) |
| Email | forwarders, autoresponders, default address, routing | Yes | Postfix virtual aliases, per-domain local/remote relay, Dovecot Sieve vacation |
| Email | filters, global filters, spam filters | Node/Integration | Sieve filters yes; SpamAssassin/Rspamd must be installed |
| Email | SPF/DKIM/DMARC, deliverability, encryption, archiving, importers | Partial | SPF/DKIM/DMARC yes; PGP/archiving/importers planned |
| Email | mailing lists, calendars/contacts, CalDAV/CardDAV | Partial | mailing lists via Postfix aliases; CalDAV/CardDAV planned |
| Email | track delivery, disk usage, queue | Yes | queue admin is admin-only |
| Databases | PostgreSQL/MariaDB create/delete/password/dump/optimize | Yes | engine-specific agent operations |
| Databases | users, grants, remote hosts | Yes | pg_hba / MySQL host grants |
| Databases | database wizard, import/export, repair | Partial | create wizard, dumps; SQL import/repair UI planned |
| Programming | PHP version selector/MultiPHP, extensions | Yes/Node | installed versions discovered from `/etc/php` |
| Programming | Node.js/Python/Ruby apps, env vars, logs | Node | systemd units per account |
| Programming | Git version control/deployment, SSH access, terminal | Yes | clone/pull/status; command runner as account user |
| Programming | Perl modules, Composer, custom error logs | Planned/Node | Composer/Perl depend on node tooling |
| SSL | AutoSSL/Let’s Encrypt, install, CSR, private key, force HTTPS | Yes* | certbot webroot; CSR UI planned |
| Security | IP blocker, hotlink/leech, 2FA, API tokens, SSH keys | Yes | nftables + panel policies |
| Security | ModSecurity, virus scanner, password-protected directories | Node | ClamAV scan hook; ModSecurity integration boundary |
| Statistics | bandwidth, raw logs, errors, visitors, resource history | Yes/Partial | nginx logs + metrics; AWStats-style reports planned |
| Advanced | cron, DNS track, MIME, indexes, error pages, API shell | Yes/Partial | API tokens and command runner; shell is account-scoped |

## Administrator panel

| Area | Capability | State | Notes |
| --- | --- | --- | --- |
| Server | overview, load/CPU/RAM/disk/network/uptime | Yes | poller + agent metrics |
| Server | service status/restart, process manager, logs, reboot | Yes | systemd + process kill |
| Accounts | create/modify/suspend/unsuspend/terminate, package/quota/IP changes | Yes | idempotent provisioning steps |
| Accounts | list suspended/over-quota/parked/subdomains, email users, force password change | Partial | filters and bulk mail planned |
| Packages | create/edit/delete, resource limits, feature lists, PHP restrictions | Yes | reseller package flag |
| Resellers | create, privileges, ownership, limits, ACL | Partial | account ownership + reseller ACL table; dedicated UI limited |
| DNS | zones, records, templates, DNSSEC, cluster/sync | Partial | zone/record/DNSSEC yes; templates table seeded; cluster planned |
| IP | add/remove/assign, shared/dedicated, IPv4/IPv6, rDNS | Admin | inventory table; OS networking changes are manual |
| Mail server | Postfix/Dovecot config, queue, SPF/DKIM/DMARC, rate limits | Node/Partial | queue/config managed; per-domain rate limiting planned |
| Web server | nginx vhosts, PHP-FPM, modules, logs, optimization | Yes/Node | PHP versions and pools; module UI planned |
| Database server | PostgreSQL/MariaDB config, users, remote, repair/optimize | Node | DB-level operations; server config file editor planned |
| Backup | schedules, retention, destinations, full/server backup, verify | Implemented/Partial | account schedules, retention, checksums and S3/SFTP/FTP/WebDAV uploads; full-server backup is not automated |
| Security | brute-force protection, firewall, ModSecurity, SSH policy, password policy, advisor | Partial | login throttling, nftables, SSH keys, policy settings; WAF rules table |
| Server config | hostname, nameservers, resolver, time, services, log rotation | Partial | hostname/time/services; resolver UI planned |
| Software | APT package search/install/remove, OS updates, PHP install | Yes | agent package operations |
| Maintenance | reboot, process/disk/log management, task queue | Yes | jobs + agent system ops |
| Migration | transfer tool, server-to-server, account import/export | Planned | backup restore covers same-panel moves |
| API/dev | REST API, tokens, hooks, plugins, custom themes/locales | Partial | API + tokens + HMAC webhooks + audit; plugins/theme manager planned |
| Admin | branding, feature manager, notifications, update channel, locale | Partial | branding/settings and feature lists; locale packs planned |

## Integration boundaries

These capabilities require software that BPanel does not bundle or that is a third-party product. BPanel exposes the configuration surface and reports the capability as unavailable instead of pretending it works:

- commercial website builders and app marketplaces;
- a full WAF rules marketplace (nftables and reverse-proxy hooks are provided);
- CalDAV/CardDAV groupware;
- S3/SFTP backup destinations;
- server-to-server migration agents;
- billing/invoicing (the API is ready to be consumed by a billing service).

## Verification

Every item marked **Yes** has been exercised on a Debian/Ubuntu node through the API, not only through the UI:

- account provisioning, website vhost, PHP execution, DNS resolution, mail delivery, Sieve filtering/autoresponder, database user login, SSL, FTP, firewall block/unblock, cron, backups, suspend/unsuspend, WordPress install, Git clone, command runner;
- migrations and seed on PostgreSQL 18;
- `pnpm typecheck`, `pnpm build`, `pnpm test`, `cargo test`, API smoke test, nginx/BIND/Postfix/Dovecot configuration checks, Redis `PING` and `/healthz`.
- Installer shell syntax and systemd unit checks; run the one-line install on a staging host before production (see `docs/INSTALL.md`).
