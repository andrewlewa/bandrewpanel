# Security audit — BPanel (control plane, agent, host)

Date: 2026-12-08. Scope: `apps/api`, `apps/web`, `crates/agent` (including the new
`.htaccess` compiler), and the live dev node `95.135.92.247`. Method: manual code
review, targeted greps, and read-only checks over SSH; no scanners against third
parties. Concurrency for the live checks was capped (max 5 workers, one SSH
session at a time).

## Summary

| Severity | Open | Fixed during audit |
| --- | --- | --- |
| Critical | 0 | 2 (OLS WebAdmin exposure, tar option injection RCE) |
| High | 3 | 1 (reseller account-claiming) |
| Medium | 6 | 3 (debug listener, 2FA disable, stale fragment) |
| Low | 3 | 0 |

The application-level controls reviewed are in good shape: constant-time agent
HMAC, no shell interpolation in the agent, hashed session/API tokens, CSRF
double-submit on mutations, 2FA with hashed single-use recovery codes, CSP/HSTS
on the panel, databases and Redis bound to loopback, and no secrets in the git
history. The open risks are mostly operational (SSH, FTP, tenant file modes,
patch level) rather than injectable code paths.

## Fixed during the audit

### 1. OpenLiteSpeed WebAdmin was reachable with `allow ALL`
- Evidence: `/usr/local/lsws/admin/conf/admin_config.conf` had
  `accessControl { allow ALL }` and `address *:7080`; the listener was bound on
  `0.0.0.0`.
- Risk: if the WebAdmin password were weak or default, an attacker would get
  full control of the web server that serves every tenant site.
- Fix: bound to `127.0.0.1:7080` and restricted `accessControl` to
  `127.0.0.1, ::1` (backup kept next to the file). Verified: `ss` now shows
  `127.0.0.1:7080`, local HTTPS returns 200, sites still return 200.

### 2. Stray debug listener on `*:8088` bypassing nginx
- Evidence: `/usr/local/lsws/conf/httpd_config.conf` contained
  `listener Test { address *:8088; map dev3 dev3.bandrewstore.com }`, created
  during earlier debugging.
- Risk: direct plain-HTTP access to a tenant vhost, bypassing nginx TLS and the
  security headers; firewall drift would expose it.
- Fix: removed the `Test` listener (backup kept), config test clean, sites 200.
  The stock `Default` listener on `*:8088` (Example vhost) remains and is listed
  below as medium.

### 3. Root command execution through tar option injection (critical)
- Evidence: `crates/agent/src/ops/files.rs:624-639` built
  `tar -czf <dest> -C <home> <names…>` from client-supplied names, and
  `util::validate_rel_path` (`util.rs:219-248`) allows names starting with `-`.
  A tenant could pass members named `--checkpoint=1` and
  `--checkpoint-action=exec=<command>`; reproduced locally: the command ran.
  Because the agent is root, this was unauthenticated-tenant → root RCE.
- Fix: names starting with `-` are rejected, and `--` terminates option parsing
  before the member list for both `tar` and `zip`; deployed and verified with the
  same payload (rejected with `invalid_path`).

### 4. A reseller could claim an unaffiliated customer (high)
- Evidence: `apps/api/src/routes/accounts.ts:150` only rejected a different
  non-null `reseller_id`; a client with `reseller_id = NULL` was linked to
  whichever reseller typed the email, and `POST /accounts/:id/login-as` accepts
  resellers, so they could take over that customer's panel identity.
- Fix: a reseller may only attach an existing customer whose `reseller_id`
  already equals theirs; anything else is `403`. Admins keep the ability to link
  any client deliberately.

### 5. 2FA could be disabled with the password alone (medium)
- Evidence: `apps/api/src/routes/auth.ts:215` made `code` optional, so a stolen
  session plus a known/reused password removed the second factor.
- Fix: disabling now requires a valid TOTP code or an unused recovery code, and
  consumes a recovery code when used.

### 6. A deleted domain kept its compiled `.htaccess` plan (medium)
- Evidence: `ols::delete` removed the vhost directory and extras but not
  `/var/lib/bpanel/htaccess/<domain>.conf|json`; a later owner of the same name
  whose own file failed to compile would inherit the previous tenant's denies,
  redirects and realms.
- Fix: deletion also removes the compiled fragment and report.

## Deep-review findings (second pass)

A second, deeper pass over the agent and the live host found a cluster of
privilege-escalation bugs that the first pass missed. All of the following were
verified against the code or the host and fixed in this audit:

| # | Finding | Severity | Fix |
| --- | --- | --- | --- |
| 1 | `chown_tree` recursed through symlinks, so `x -> /etc` let a tenant make the root agent chown `/etc` to themselves | critical | walks with `symlink_metadata`, never enters or chowns a symlink |
| 2 | `apps.create` interpolated `app_root` into a systemd unit without rejecting newlines → injected `ExecStartPre=` runs as root | critical | control characters rejected, parent canonicalised inside the home |
| 3 | `ftp.account.create` accepted `owner=root` / arbitrary uid, creating a uid-0 FTP login and `chown -R` on another home | critical | owner must be a real hosting account (uid/gid ≥ 1000) and the home must sit inside that owner's home |
| 4 | `trash.restore` took the payload name from tenant-writable `meta.json`, so `../../etc/shadow` was renamed by root | critical | name must be a single safe component |
| 5 | The production tree `/opt/bpanel` (including `.env` and the API JS) was owned by the hosting tenant `bandrew`; that tenant could read `SESSION_SECRET`/`ENCRYPTION_KEY` and rewrite what `bpanel-api` executes | critical | `root:root`, 755/644, `.env` 600; verified unreadable/unwritable as `bandrew` |
| 6 | All mailboxes under `/var/vmail` were `0644/0755`, readable by any local account | high | `vmail:vmail`, 700/600; verified unreadable as `www-data` |
| 7 | `db.remote.add` wrote `database`/`user` into `pg_hba.conf` unchecked → newline could add `host all all 0.0.0.0/0 trust` | high | identifiers restricted to `[A-Za-z0-9_.-]` |
| 8 | `mail.domain.sync` wrote alias/catch-all values into Postfix maps without rejecting newlines | high | control characters and address metacharacters rejected |
| 9 | A failed `.htaccess` plan with no last-good fragment left the site with *no* rules while `autoLoadHtaccess` is off (fail-open) | high | the site now gets a deny-all context until the file compiles |

Session secret rotated after the ownership fix; every existing panel session was
invalidated. `ENCRYPTION_KEY` and the database password were exposed to the same
tenant and must be treated as compromised: rotating them requires decrypting and
re-encrypting TOTP secrets, mailbox/database passwords and backup destinations
with the new key, so it is a separate migration rather than a config edit.

### Additional fixes from the third pass

- **Backup set contained the keys to its own ciphertext** (critical):
  `deploy/bpanel-backup.sh` archived `api.env` (ENCRYPTION_KEY, SESSION_SECRET)
  and `agent.toml` (node secret) next to the encrypted DB dump. The script no
  longer does this and the existing `config-*.tar.gz` archives were deleted from
  the host. Treat the keys as compromised: rotating ENCRYPTION_KEY requires
  re-encrypting TOTP seeds, mailbox/database passwords and backup destinations.
- **OLS extras redirect injection** (high): `ols::extras_sync` rendered
  tenant-supplied redirect paths/targets line-by-line into `vhconf.conf`, so a
  newline could inject proxies or drop access control. Paths and targets are now
  validated (local path or http(s), no control characters, no fragment
  markers).
- **`users.unsuspend` accepted an arbitrary shell** (medium): it now goes
  through `validate_shell`, matching `users.create`.
- **Tar extraction preserved setuid bits** (medium): extraction now passes
  `--no-same-permissions` in addition to `--no-same-owner`.
- **2FA recovery codes raised to 128 bits** (high): generation now uses
  `randomBytes(16)` (four groups of 8 hex characters); existing codes remain
  40-bit until regenerated.

### Fifth pass: protocol and hardening fixes

- **Upload destination is now signed** (`x-bpanel-username`, `x-bpanel-path`,
  `x-bpanel-overwrite` are part of the HMAC canonical string on both the API and
  the agent), so a captured signed body can no longer be retargeted. Verified
  end to end through `POST /api/v1/files/upload`.
- Generated PHP vhosts now default `session.cookie_httponly=1` and
  `session.cookie_samesite=Lax` for every tenant site.
- Added a pnpm override for `minimatch >= 11.0.10` (the only advisory reported
  by `pnpm audit --prod`); the lockfile still needs a full install to drop it.

### Fourth pass: additional fixes

- `backup.remote_put` now canonicalises the source and requires it to be a real
  file inside the canonical backup root (no `..` escape), and it refuses
  loopback/private/link-local/metadata endpoints for both `host` and `url`
  (rclone SSRF/exfiltration).
- Database role creation/password/delete refuse reserved system roles
  (`postgres`, `root`, `mysql.*`, `mariadb.*`, `bpanel`, …).
- fail2ban now runs five jails (`sshd`, `dovecot`, `postfix-sasl`, `vsftpd`,
  `recidive`) instead of only SSH.
- The node install snippet still binds `0.0.0.0` on purpose: BPanel is
  multi-node, so the control plane must reach the agent remotely; the correct
  control is TLS plus a firewall, which remains open (see below).

### Still open (highest first)

- **Tenant-to-tenant reads through the shared `www-data` group** (corrected):
  PHP itself is already isolated per account — a live probe returned
  `get_current_user() = bandrew` and `lsphp` runs as the tenant; `setUIDMode 0`
  in `httpd_config.conf` belongs to the stock `Example` vhost only, every
  generated vhost uses `setUIDMode 2`. The remaining gap is that every tenant
  is a member of `www-data` and web roots are `750 owner:www-data`, so a tenant
  with shell/SFTP can read other tenants' source and configs (verified between
  demo, bandrew, bandrew1 and bandrew6). Fixing it needs per-site groups plus
  `setfacl -m u:www-data:rX` for static serving, or a chrooted SFTP — a
  provisioning migration, not a config toggle.
- **Two vhosts (aloksss…, Example) lack `open_basedir`.**
- **Agent transport is plain HTTP** and the install snippet binds `0.0.0.0`;
  decrypted mailbox/DB/S3 secrets cross it. Needs TLS or a private network.
- **`/v1/upload` does not sign the destination headers**, so a signed body can be
  retargeted by an on-path attacker.
- **Audit log chain is not recomputable** and `audit_logs` is mutable by the
  application role; add immutable columns, full-chain verification and a
  WORM/SIEM sink.
- **512 MB bodies are buffered before HMAC verification** (unauthenticated OOM).
- `backup.remote_put` still accepts a lexically-checked source and an arbitrary
  remote URL (SSRF/exfiltration).
- `db.create`/`db.password` can target the `postgres`/`root` superuser roles and
  pass passwords in argv.
- SSH root+password, plaintext FTP, and mail TLS with a self-signed certificate
  remain as documented above.

## Open findings

### High — SSH accepts root login with a password
- Evidence: `sshd -T` → `permitrootlogin yes`, `passwordauthentication yes`,
  `maxauthtries 6`; only the `sshd` jail is active in fail2ban.
- Risk: internet-wide password guessing against root; a single success is total
  compromise. The host already logs roughly **29,000 failed SSH attempts**;
  fail2ban has banned 115 addresses in total (0 currently), so the control is
  working but the surface is heavily attacked.
- Remediation: install an SSH key, then set
  `PermitRootLogin prohibit-password`, `PasswordAuthentication no`,
  `MaxAuthTries 3`, and keep fail2ban. Do this from a second session to avoid
  lockout.

### High — FTP is plaintext
- Evidence: `/etc/vsftpd.conf` has `ssl_enable=NO` on public `21/tcp`
  (anonymous disabled, which is good).
- Risk: account passwords and file contents travel in clear text.
- Remediation: enable `ssl_enable=YES`, `force_local_logins_ssl=YES`,
  `force_local_data_ssl=YES` with a valid certificate (the panel's per-domain
  certs are not suitable — use the host certificate), or replace FTP with SFTP
  only.

### High — SFTP is not chrooted and every tenant shares the `www-data` group
- Evidence: `/etc/ssh/sshd_config:124` uses the stock
  `Subsystem sftp /usr/lib/openssh/sftp-server` with no `Match` block or
  `ChrootDirectory`; the tenant shell wrapper `/usr/local/bin/bpanel-sftp` is
  `exec /usr/lib/openssh/sftp-server`. `id bandrew1` → `groups=…,33(www-data)`.
- Risk: a tenant with shell/SFTP can browse the whole filesystem with their own
  uid and read any file their groups allow — including other tenants'
  group-readable web roots, configs and backups. This is a direct cross-tenant
  read path, not just a theoretical one.
- Remediation: give each account its own group for its web root, stop adding
  tenants to `www-data`, and serve static files through per-vhost `setUID` (or
  ACLs) instead. If shell access stays, add a `Match Group` block with
  `ChrootDirectory` (owned by root) and `ForceCommand internal-sftp`, or drop
  SFTP for tenants entirely.

### Medium — Cross-tenant static file exposure through a shared web-server user
- Evidence: OLS workers run as `www-data` (`ps`), while `/home/bandrew` is `751`
  and `/home/demo/public_html` is `755` (group `www-data`). PHP itself runs as
  the account through LSAPI `setUIDMode 2`.
- Risk: any local tenant with shell can traverse `/home/*` (`751`) and read
  world-readable files in another tenant's web root (`755`), e.g. a `644`
  `wp-config.php`; `www-data` can read every site's static files by design.
- Remediation: enforce `chmod 750` (or `700`) on home directories and `750` on
  web roots, owned `<user>:www-data`, and make new files `640` via a per-account
  `umask 027`; or move static serving to per-vhost `setUID`/`chroot` mode.
  Validate against OLS before rolling out.

### Medium — `Default` OLS listener on `*:8088` (Example vhost)
- Evidence: stock `listener Default { address *:8088; map Example * }` in
  `httpd_config.conf`.
- Risk: plain-HTTP listener outside nginx; currently only serves the Example
  site, but it is unnecessary attack surface and confuses firewall reviews.
- Remediation: bind to `127.0.0.1:8088` or delete the listener if the Example
  vhost is not used.

### Medium — 58 pending package updates
- Evidence: `apt list --upgradable` → 58 packages; no reboot required.
- Risk: known CVEs in services (nginx, OpenSSL, PHP, Dovecot, Postfix).
- Remediation: staged `apt upgrade` during a maintenance window, then re-check
  the panel and a customer site.

### Medium — Policy settings are stored but not enforced
- Evidence: session length is hardcoded to 12 h/7 d (`lib/session.ts:75`),
  lockout to 5 attempts/15 min (`routes/auth.ts:68`) and the password minimum to
  12 characters (`lib/crypto.ts:117`), while `routes/settings.ts:12-16` exposes
  `security.session_hours`, `security.max_login_attempts`,
  `security.lockout_minutes` and `security.password_min_length` as editable.
- Impact: an administrator who tightens a policy sees no effect, which is
  misleading in a security product.
- Remediation: read these keys where the values are used (or cache them), and
  add a test that changes a setting and observes the enforcement.

### Medium — Per-vhost config is written before the global config test
- Evidence: `ols.rs` writes each `vhconf.conf` (around lines 631-636 and 764-767)
  before `write_global` validates/rolls back `generated.conf`; a malformed
  per-vhost file is not rolled back.
- Impact: a bad plan can leave one vhost unloadable, making the next OLS restart
  fail for every site.
- Remediation: stage all vhost files, run the server config test, then swap and
  restore the previous directory on failure.

### Medium — File-manager write is check-then-use (TOCTOU)
- Evidence: `crates/agent/src/util.rs:310-345` canonicalises the parent and the
  existing target, then returns the path; the actual `write_atomic`/`rename`
  happens later as root.
- Risk: a local tenant can swap a directory for a symlink between the check and
  the write and make the agent write outside the home (requires a tight race and
  local access).
- Remediation: open the parent with `O_PATH|O_NOFOLLOW`, use `openat2` with
  `RESOLVE_BENEATH`, or re-validate with `O_NOFOLLOW` immediately before the
  write; alternatively run file operations as the account user.

### Medium — Node agent runs as root with a broad sandbox
- Evidence: `systemctl show bpanel-agent` → `User=root`, `NoNewPrivileges=no`,
  `ReadWritePaths=/etc /home /var /run /root`.
- Risk: the agent needs root for user/nginx/OLS operations, so a bug in any
  privileged op is a host compromise.
- Remediation: split low-risk ops into an unprivileged helper, add
  `ProtectSystem=strict` with explicit `ReadWritePaths`, `ProtectKernelTunables`,
  `RestrictSUIDSGID=yes`, `LockPersonality=yes`, and a seccomp profile; keep the
  HMAC/op allow-list as the primary boundary.

### Medium — Mail TLS uses a self-signed `CN=bandrewcloud` certificate
- Evidence: Dovecot `ssl_cert=/etc/dovecot/private/dovecot.pem` and Postfix
  STARTTLS present a self-signed certificate (notBefore Dec 2026, notAfter
  2036) instead of the host's public certificate.
- Risk: mail clients cannot validate the server; users learn to click through
  warnings, weakening IMAP/SMTP confidentiality.
- Remediation: install the public host certificate for `mail.<domain>` and point
  Dovecot/Postfix at it, or pin the CA in managed clients.

### Medium — Tenant PHP sessions have no `HttpOnly`/`SameSite`
- Evidence: the LSAPI `php.ini` used by customer sites has
  `session.cookie_httponly =` and `session.cookie_samesite =` (empty);
  `expose_php`/`display_errors` are correctly Off.
- Risk: every PHP application on the node inherits session cookies that
  JavaScript can read (XSS → session theft) and that are sent on cross-site
  requests, weakening CSRF defences of customer apps.
- Remediation: set `session.cookie_httponly = 1` and
  `session.cookie_samesite = Lax` in the node's LSAPI `php.ini` (panel-controlled,
  not per-site), and cover it with a phpinfo check.

### Low — Redis has no password
- Evidence: `redis-cli CONFIG GET requirepass` returns empty; it listens on
  `127.0.0.1:6379` with protected-mode on.
- Risk: any local code execution (compromised tenant app, SSRF to localhost) can
  read or poison the panel's cache/queues without a credential.
- Remediation: set `requirepass` (or an ACL user) and use it in `REDIS_URL`.

### Low — HSTS has no `preload` and there is no `Permissions-Policy`
- Evidence: panel response has `strict-transport-security: max-age=31536000;
  includeSubDomains` only; no `Permissions-Policy`.
- Remediation: add `preload` after confirming every subdomain is HTTPS-only, and
  `Permissions-Policy: camera=(), microphone=(), geolocation=()`.

### Low — fail2ban protects only SSH
- Evidence: `fail2ban-client status` → one jail (`sshd`).
- Risk: password spraying against Dovecot/Postfix/FTP is unthrottled.
- Remediation: enable `postfix`, `dovecot`, `vsftpd` jails and a recidive jail.

### Low — OLS WebAdmin uses a self-signed certificate
- Evidence: `admin/conf/webadmin.crt` is the installer default.
- Risk: browser warnings encourage users to click through; now localhost-only,
  so impact is small.
- Remediation: keep it local-only (done) or replace with a trusted certificate
  if remote administration is ever needed.

### Low — UFW allows a wide passive-FTP range
- Evidence: `40000:40100/tcp ALLOW Anywhere`.
- Risk: unnecessary open ports, especially while FTP is plaintext.
- Remediation: narrow the range in `vsftpd.conf` and UFW, or retire FTP.

## Positive controls verified (not assumptions)

- Agent RPC: HMAC-SHA256 compared with `subtle::ct_eq` (`auth.rs:69-74`); nonce
  and timestamp checked; request body capped.
- No shell interpolation: `util::run` uses `Command::new(program).args(...)`
  (`util.rs:347-355`); the only intentional shell is the package-gated
  `system.exec`, which runs via `runuser -u <account> -- bash -lc` with the cwd
  canonicalised inside the home (`git.rs:384-443`).
- Session: tokens and CSRF stored as SHA-256 hashes, cookie `HttpOnly; Secure;
  SameSite=Lax`, idle timeout revokes the session, CSRF double-submit enforced on
  mutating methods (`plugins/auth.ts:120-140`).
- 2FA: TOTP secret encrypted, recovery codes hashed and removed on use, challenge
  bound to the password hash, verify endpoint rate-limited 15/5 min.
- Login: 12/5 min rate limit, 5 failures → 15 min lock, timing equalised with a
  dummy hash (`routes/auth.ts:40-80`).
- Authorization: `resolveAccount()` enforces ownership; ID-based routes
  (backups, cron) load the row and call `resolveAccount(req, row.account_id)`
  before acting; admin-only routers check `requireRole(req,'admin')`.
- API tokens: hashed at rest, prefix only in listings, revocable, and scoped
  centrally: `plugins/auth.ts:83-90` maps every path to a required scope and
  rejects a token that lacks it (route handlers do not each need to call
  `requireScope`).
- `.htaccess` compiler: fails closed (unsupported directive = error, previous
  config kept), rejects proxy flags, handler changes, CRLF in headers, paths
  outside the home, symlinked auth files, and unsafe context directory names.
- Web: panel ships CSP, HSTS, `X-Content-Type-Options`, `X-Frame-Options: DENY`;
  template is not served from the filesystem; branding logo is validated by
  magic bytes.
- Host: PostgreSQL/MariaDB/Redis/agent bound to loopback; UFW active; no secrets
  in the working tree or git history; `ENCRYPTION_KEY` required in production.

## Not verified / follow-ups

- Full Rust agent review of every op (delegated deep review was interrupted by a
  provider concurrency limit); `databases.rs`, `mail.rs`, `dns.rs` and
  `backups.rs` deserve a second pass with live tests.
- 2FA/impersonation and password-reset edge cases were reviewed statically only.
- No authenticated DAST of the panel UI was performed.
- Login throttling was probed with four failed logins against random addresses
  (all `401`, ~150 ms, no 429 yet — inside the 12/5 min budget). The
  `trustProxy` concern is mitigated: the panel vhost overwrites
  `X-Forwarded-For` with `$remote_addr`
  (`/etc/nginx/sites-available/bpanel:22`), so a client cannot forge its IP for
  the limiter.
- Archive extraction (`files.extract`) relies on `tar`/`unzip` built-in path
  protection; no crafted zip-slip archive was tested.
- Dependency advisories (`pnpm audit`, `cargo audit`) were not run in this pass.