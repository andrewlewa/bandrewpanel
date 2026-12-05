# Feature audit

This audit compares the requested inventory with the implementation in this
repository. It is deliberately conservative: a feature is **Tested** only when
it has been exercised against a real node through the API.

Legend: **Tested**, **Implemented**, **Partial**, **Integration**, **Not yet**.

## Client surface

| Area | Capability | Status | Notes |
| --- | --- | --- | --- |
| Dashboard | account/domain/disk/bandwidth/inode/CPU/RAM/process/DB/mail stats | Tested | live metrics + account counters |
| Dashboard | profile, password, language field, timezone, contact, 2FA, sessions | Implemented | language field is stored; UI translations are not bundled |
| Files | browse/upload/download/edit/rename/copy/move/delete/trash | Tested | agent path confinement; protected system directories; multi-select bulk trash |
| Files | ZIP/TAR compress/extract, chmod, search, disk usage | Tested | |
| Files | image manager/converter/resizer | Not yet | ImageMagick integration not exposed |
| Files | FTP accounts, FTP connections | Tested | vsftpd; anonymous FTP not enabled; SFTP uses public node IP and an SFTP-only shell wrapper |
| Files | Web Disk / WebDAV | Not yet | no WebDAV server in the panel stack |
| Files | file manager, drag-and-drop, folder upload, bulk delete | Tested | authenticated account scope; protected system folders |
| Files | backup/restore | Tested | account archives, checksum, restore |
| Domains | primary, addon/parked, subdomain, alias, docroot | Tested | web server + DNS |
| Domains | redirects, wildcard aliases, routing | Tested | safe per-site access/header rules; per-vhost .htaccess mod_rewrite on OpenLiteSpeed |
| Domains | DNS editor A/AAAA/CNAME/MX/TXT/SRV/CAA/DMARC, DNSSEC | Tested | BIND validation; type-aware fields including SRV priority/weight/port/target and CAA flags/tag/value |
| Domains | DNS propagation/lookup | Tested | resolver query endpoint |
| Domains | dynamic DNS | Not yet | |
| Websites | hosting, PHP versions, PHP INI, isolated PHP process | Tested | per-account PHP process; installed PHP versions are detected by the agent and offered by the installer/UI, with automatic fallback if a requested version is unavailable; per-site PHP settings are allow-listed |
| Websites | WordPress install/update/plugins/themes | Tested | |
| Websites | WordPress staging/clone | Not yet | manual clone workflow only |
| Websites | site builder, SEO, site-quality monitoring | Not yet | integration boundary |
| Websites | error pages, MIME, handlers, index files | Tested | web-server includes |
| Websites | hotlink/leech protection, directory privacy | Tested | |
| Email | mailboxes, quota, password, webmail | Tested | built-in webmail reads/sends/deletes; sent copy appended to the IMAP Sent folder and verified |
| Email | forwarders, autoresponders, catch-all, routing | Tested | Sieve vacation verified |
| Email | Sieve filters, spam-to-Junk rule | Tested | requires `X-Spam-Flag` from a spam daemon |
| Email | mailing lists | Tested | Postfix alias expansion |
| Email | SPF/DKIM/DMARC, deliverability | Tested | DNS records + DKIM; inbound ClamAV rejection |
| Email | global filters, PGP, archiving, importers, CalDAV/CardDAV | Not yet | integration boundary |
| Email | queue, disk usage, trace | Implemented | admin queue |
| Databases | PostgreSQL/MariaDB create/delete/password/dump/optimize | Tested | |
| Databases | users, grants, remote hosts | Tested | |
| Databases | SQL import/repair UI, phpMyAdmin/phpPgAdmin | Not yet | |
| Programming | PHP selector, Node/Python/Ruby apps, Git, terminal, cron | Tested | systemd apps + runner |
| Programming | PHP extension manager, Composer/Perl helpers | Partial | admin-controlled vetted extension packages; arbitrary `.so` upload is intentionally disabled |
| SSL | Let's Encrypt, self-signed, install, renewal, force HTTPS | Tested | auto-renew scheduler |
| SSL | CSR/private-key UI | Not yet | custom cert install exists |
| Security | IP blocker, 2FA, API tokens, SSH keys, audit | Tested | |
| Security | ClamAV mail milter, password-protected dirs | Tested | EICAR rejected before queue; ModSecurity/WAF not bundled |
| Statistics | bandwidth, raw logs, errors, resource history | Implemented | AWStats/Analog not bundled |
| Advanced | cron, DNS track, MIME, indexes, API shell | Implemented | |

## Administrator surface

| Area | Capability | Status | Notes |
| --- | --- | --- | --- |
| Server | overview, CPU/RAM/disk/network, services, processes, logs, reboot | Tested | agent metrics and systemd |
| Accounts | create/terminate/suspend/unsuspend, package/quota/password | Tested | per-account lock + reprovision |
| Accounts | bulk email, forced password change, migration | Partial | bulk suspend/unsuspend/terminate and selection UI tested; bulk email/import/migration not yet |
| Packages | CRUD, resource limits, feature lists, PHP versions | Tested | |
| Resellers | create, ownership, ACL, limits | Partial | API/table complete; dedicated advanced UI limited |
| DNS | zones/records, DNSSEC, templates | Partial | templates table; cluster/sync not yet |
| IP | inventory, shared/dedicated, IPv4/IPv6, rDNS | Implemented | OS IP changes are manual |
| Mail server | Postfix/Dovecot, queue, DKIM/SPF/DMARC | Tested | rate limiting/reputation not yet |
| Web server | nginx edge proxy to OpenLiteSpeed, isolated PHP, logs | Tested | node agent selects `nginx-ols`; direct nginx and direct OLS remain fallbacks |
| Database server | config/users/remote/repair | Partial | DB-level operations; server config editor not yet |
| Backup | schedules, retention, destinations, account restore | Tested | full-server backup not yet |
| Security | brute force, firewall, policies, advisor | Partial | WAF rules not bundled; ClamAV mail scanning available |
| Server config | hostname, nameservers, time, services | Partial | resolver UI not yet |
| Software | APT, OS updates, PHP install | Tested | |
| Maintenance | reboot, process/disk/log, queue | Tested | |
| Migration | transfer, server-to-server, import/export | Not yet | |
| API/dev | REST, tokens, HMAC webhooks, audit | Tested | plugins/theme/locale manager not yet |
| Admin | branding, feature lists, notifications, updates | Partial | logo upload, optional wordmark and automatic favicon in Settings → Branding; locale packs/theme manager not yet |

## Verification evidence

- PostgreSQL 18 migrations and seed.
- Real account provisioning: website vhost, PHP process, DNS zone, mailbox,
  certificate, cron and backup.
- Mail delivery and IMAP, Sieve filter, vacation response, mailing list.
- Dovecot 2.3 (Ubuntu 24.04) and 2.4 configuration paths; Ubuntu 24.04 VPS
  delivered a message over SMTP, read it over IMAPS, and emitted a Sieve
  vacation response.
- Ubuntu 24.04 VPS lifecycle: account provision, DNS TXT via BIND, FTP
  login/listing, MariaDB create/drop, cron execution, backup checksum, and
  clean termination (user, home, pool, zone, vmail, database, crontab).
- ClamAV Milter rejected an EICAR attachment at SMTP; a clean message was
  delivered and read over IMAPS afterward.
- Webmail server-side HTML sanitizer removed scripts, iframes, event handlers
  and `javascript:` hrefs while preserving safe body markup.
- Command runner: package `shell_access=false` returned 403, missing CSRF
  returned 403, symlink and lexical `..` cwd escapes were rejected, and a
  files-only API token could not call accounts/terminal/token endpoints.
- Webmail list/read/send/delete through Dovecot IMAPS and Postfix submission.
- FTP login and directory listing; WordPress install/login page; Git clone.
- DNSSEC toggle, database create/grant, SSL issuance/renewal.
- `pnpm typecheck`, `pnpm build`, `pnpm test` (7), `cargo test` (6),
  `node e2e/smoke.mjs` (10), `php-fpm -t`, `nginx -t`, `named-checkconf`.
- Redis health: `redis-cli ping` → `PONG`; `/healthz` reports `redis: true`.

## Production blockers still open

These are not cosmetic; they must be resolved before calling the inventory
"complete":

1. Account transfer/import/export and server-to-server migration.
2. CalDAV/CardDAV, PGP mail, mail archiving/importers.
3. WordPress staging/clone and a broader application catalog.
4. Full-server backup and restore verification.
5. phpMyAdmin/phpPgAdmin or an equivalent SQL console.
6. ModSecurity/WAF rule management and WebDAV/Web Disk.
7. Reseller-facing advanced ACL UI and bulk account operations.
8. PHP extension manager, Composer/Perl helpers, image tools.
9. Formal external penetration test and load test.
