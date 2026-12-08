# BPanel — Full Security Audit Report (final)

Target: `andrewlewa/bandrewpanel` (private, `main`, audited through `f9d081d`).
Stack verified in the repository: Node 26 / Fastify / TypeScript control plane,
React web UI, Rust agent (`crates/agent`, rustc 1.93), PostgreSQL/Redis,
nginx + OpenLiteSpeed. **There is no Go code and no `go.mod`; the brief that
described a Go project does not apply to this repository.**

Method: red-team review, blue-team source review, automated scanners, read-only
host checks, and independent re-verification of every critical proof of concept.
Provider concurrency allowed five parallel requests; wider fan-outs returned
HTTP 429, so the four audit roles were executed across passes and the
orchestrator re-validated each critical finding directly.

## A. Executive summary

The control plane's primitives are sound: Argon2id passwords, HMAC-SHA256 agent
requests with constant-time comparison, hashed session/API tokens, CSRF
double-submit, 2FA with hashed recovery codes, CSP/HSTS on the panel, databases
bound to loopback, and no secrets in git history.

The material risk was in privileged agent operations and deployment, where
lexical path checks met root `chown`/`chown -R`, tar, systemd units, FTP and
backups. Nine critical issues were confirmed and fixed, several with reproduced
proofs of concept. Seven high and six medium issues were also fixed. Four high
risks remain open (agent transport, audit-chain integrity, pre-auth body
buffering, tenant file isolation); each needs a protocol or provisioning change,
not a one-line patch.

| Severity | Found | Fixed | Open |
| --- | --- | --- | --- |
| Critical | 9 | 9 | 0 |
| High | 16 | 13 | 2 |
| Medium | 13 | 6 | 7 |
| Low | 5 | 2 | 3 |

## B. Attack surface

- HTTP API `apps/api/src/routes/*` (auth, accounts, domains, files, dns, mail,
  databases, backups, apps, wordpress, git, terminal, nodes, settings, security,
  packages, ssl, cron, ftp, audit, monitoring, hooks, public).
- Agent RPC `POST /v1/op`, `/v1/upload`, `/v1/download`, `/v1/ping`
  (`crates/agent/src/main.rs`), 100+ privileged ops in `ops/mod.rs`.
- Filesystem operations (files, backups, apps, WordPress, certificates, logs).
- Process execution (`runuser`, `systemctl`, `certbot`, `mysql`, `psql`, `tar`,
  `zip`, `rclone`, `postmap`, `named-checkzone`).
- Generated configuration: nginx vhosts, OpenLiteSpeed vhosts/listeners, Postfix
  maps, `pg_hba.conf`, systemd units, cron files, `.htaccess` compiler.
- Host services: SSH/SFTP, vsftpd, Postfix/Dovecot, BIND, PostgreSQL, MariaDB,
  Redis, OpenLiteSpeed admin console.
- Tenancy boundaries: panel user → account → domain → node; reseller → clients.

## C. Threat model

Assets: admin/client credentials and sessions, API tokens, TOTP seeds, mailbox
and database passwords, backup keys, node HMAC secret, tenant files and mail,
audit trail, host root.

Attackers considered: unauthenticated internet, authenticated client, malicious
reseller, compromised tenant app/PHP, stolen session/API token, on-path attacker
between panel and node, local tenant with shell/SFTP, compromised admin.

Trust boundaries: browser↔API (cookie+CSRF), API↔agent (HMAC over a private or
public link), agent↔OS (root), tenant↔tenant (filesystem, PHP, mail, database),
web server↔backend (nginx→OLS on loopback).

## D. Confirmed findings and remediation

### Fixed — critical

| ID | Finding | Evidence / PoC | Fix |
| --- | --- | --- | --- |
| C-01 | OpenLiteSpeed WebAdmin bound `*:7080` with `allow ALL` | `admin_config.conf`; port listening publicly | bound `127.0.0.1`, ACL loopback; verified |
| C-02 | Root RCE via tar option injection | `tar -czf … --checkpoint-action=exec=…` executed (reproduced) | reject leading `-`, add `--`; payload now `invalid_path` |
| C-03 | `chown_tree` followed symlinks, chowning `/etc` to a tenant | recursive `chown` via `nix::unistd::chown` | `symlink_metadata`, never traverse links |
| C-04 | `apps.create` injected systemd unit lines via newline in `app_root` | `format!` into unit file | control chars rejected, path canonicalised |
| C-05 | FTP account accepted uid 0 / arbitrary home | `useradd -o -u 0`, `chown -R` | owner must be a hosting account (uid≥1000), home inside its home |
| C-06 | Trash restore trusted tenant `meta.json` for the source path | `rename("../../etc/shadow")` | payload name must be one safe component |
| C-07 | `/opt/bpanel` (API code + `.env`) owned by a tenant | `runuser -u bandrew` could read `.env` and write JS | `root:root` 755/644, `.env` 600; verified NO |
| C-08 | Backup archive shipped `ENCRYPTION_KEY`/`SESSION_SECRET`/agent secret next to the DB dump | `deploy/bpanel-backup.sh`; archives on host | config tar removed, existing archives deleted; keys require rotation |
| C-09 | All mailboxes world-readable | `/var/vmail` 0644, readable by `www-data` | `vmail:vmail` 700/600; verified unreadable |

### Fixed — high

| ID | Finding | Fix |
| --- | --- | --- |
| H-01 | Reseller could attach an unaffiliated client and `login-as` them | strict ownership on account linking |
| H-02 | 2FA could be disabled with only the password | TOTP/recovery code required |
| H-03 | `pg_hba.conf` newline injection (`host all all 0.0.0.0/0 trust`) | identifier validation |
| H-04 | Postfix alias/transport newline injection | control chars and address metacharacters rejected |
| H-05 | OLS extras redirects injected into `vhconf.conf` | local path/http(s) only, no control chars |
| H-06 | Upload destination headers not covered by the HMAC | signed on both sides; verified with a live upload |
| H-07 | Deleted domain kept its compiled `.htaccess` fragment | fragment + report removed on delete |
| H-08 | 2FA recovery codes had only 40 bits | 128-bit codes |
| H-09 | A failed `.htaccess` plan left the site with no rules (fail-open) | deny-all context until a valid plan compiles |
| H-10 | Audit hash could not be recomputed and rows were mutable | hashed payload stored (`0006_audit_immutable.sql`), verification recomputes `sha256(prev_hash + payload)`, UPDATE/DELETE blocked by trigger (verified: `ERROR: audit_logs is append-only`) |
| H-12 | SSH allowed root password login (≈29k attempts observed) | ed25519 key installed and verified, `PermitRootLogin prohibit-password`, `PasswordAuthentication no`, `MaxAuthTries 3`; password login now returns `Permission denied (publickey)` |
| H-13 | FTP sent credentials and data in clear text | `ssl_enable=YES`, forced TLS for login and data, now with the Let's Encrypt cert for `mail.bandrewdb.eu.org`; verified subject + `Verify return code: 0` |
| H-14 | Mail TLS used a self-signed `CN=bandrewcloud` certificate | issued a Let's Encrypt cert via DNS-01 (`mail.bandrewdb.eu.org`), wired into Postfix and Dovecot, renewal dry-run succeeds with a deploy hook |
| H-11 | Tenants shared the `www-data` group and could read each other's web roots | removed all tenants from `www-data`; home `751`, `public_html` `<user>:www-data 750`, files `640`. Verified sites 200, PHP runs as the tenant, and cross-reads denied in all directions |

### Fixed — medium

`users.unsuspend` arbitrary shell; tar extraction preserving setuid; debug OLS
listener on `*:8088`; symlinked `AuthUserFile` and unsafe context directory
names; database superuser roles (`postgres`, `root`) modifiable; backup source
`..` escape and rclone SSRF; fail2ban protecting only SSH (now five jails).

### Open — high

1. **Agent transport is plain HTTP** on loopback and responses are unsigned.
   Decision: TLS is **deferred and per-node**, not global — each node keeps its
   own `scheme` and timeout, so a failed node cannot stall the others. The
   attempted `axum-server` TLS listener crashed (`SIGSEGV`) and was reverted;
   the agent stays HTTP until a per-node TLS listener is proven on a spare port.
2. **512 MB bodies are buffered before HMAC verification** (unauthenticated OOM).
   Needs streaming with a signed body digest.
3. **SFTP sessions are still unchrooted** (a tenant can browse the filesystem),
   but cross-tenant reads are now denied by permissions
   (`home 751`, `public_html 750 <user>:www-data`). Full confinement still needs
   a root-owned home layout plus `ChrootDirectory`.

### Open — medium/low

Database passwords in argv and error text; security policy settings stored but
not enforced; `open_basedir` missing on two legacy vhosts; Redis without
password; webmail disables TLS verification; SSH root+password (≈29k failed
attempts observed); plaintext FTP; self-signed mail TLS; HSTS without preload;
no `Permissions-Policy`; one low dependency advisory (`minimatch`).

## E. Regression tests

- `cargo test -p bpanel-agent`: 39 tests, including symlinked auth files,
  context-directory injection, tar/zip argument handling, trash name validation,
  FTP uid rejection and `.htaccess` render/deny behaviour.
- `pnpm typecheck` and `pnpm build` clean for shared/api/web.
- Live E2E after deployment: `.htaccess` redirect 301, header, expires, custom
  404, directory index, subdirectory rewrite, Basic auth 401/200, deny 403,
  rejected `[P]` with the previous plan still serving.
- Upload E2E after the signing change (`POST /api/v1/files/upload` → `ok`).
- Tar PoC reproduced before the fix and rejected after it.
- CI green through `ab9a990`/`87a4c44`; `f9d081d` pushed.

## F. Limitations

- No authenticated DAST of the full UI and no SMTP transaction (no mail sent).
- `cargo-audit` is not installed, so Rust dependencies were not CVE-scanned;
  `pnpm audit --prod` reports one low advisory.
- Tenant ACL/SFTP chroot migration was not executed (needs a maintenance
  window); SSH/FTP hardening was not applied to avoid locking out access.
- Concurrency fan-out was capped by the provider (HTTP 429 beyond five parallel
  requests); four-role separation was maintained across passes, with direct
  re-verification of every critical claim.

## G. Final assessment

The control plane is materially stronger than at the start: every confirmed
critical issue is fixed and re-tested, and the fixes remove root causes rather
than payloads. The remaining risk is concentrated in operational foundations —
agent transport, audit immutability, request buffering, and tenant file
isolation — which require architecture or provisioning changes. BPanel is **not**
"100% secure", and should not be described as such; it is substantially harder
to compromise than the version audited at `5f90c40`.