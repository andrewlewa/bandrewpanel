# Production readiness

**Verdict: ready for a controlled production pilot, not yet a complete replacement
for every feature in the inventory.** The core account, web, DNS, mail, database,
SSL, backup, security and multi-node paths are implemented and exercised. The
open items are listed in `docs/FEATURE-AUDIT.md`; do not market them as available.

## Go-live checklist

- [ ] Panel hostname resolves to this server; TLS certificate issued by a public CA.
- [ ] `NODE_ENV=production`, `PUBLIC_URL=https://…`, `COOKIE_SECURE=true`.
- [ ] `/etc/bpanel/api.env` and `/etc/bpanel/agent.toml` are `0600 root:root`.
- [ ] PostgreSQL and Redis listen on loopback only; no public ports 5432/6379/8443.
- [ ] `bpanel-api`, `bpanel-agent`, `nginx`, PostgreSQL, Redis, BIND, Postfix,
      Dovecot, PHP-FPM and MariaDB are enabled and healthy.
- [ ] `curl -fsS https://panel.example.com/healthz` returns `database: true` and
      `redis: true`.
- [ ] First admin password changed; TOTP enrolled; recovery codes stored offline.
- [ ] `security.session_hours`, idle timeout, lockout and password policy reviewed.
- [ ] Node agent secret rotated after installation and stored only in the agent config.
- [ ] Firewall allows 80/443; 8443 only from the control plane; SSH restricted.
- [ ] PostgreSQL dump and `/etc/bpanel` backup tested on a separate host.
- [ ] SMTP outbound port 25/587 policy, rDNS/SPF/DKIM/DMARC configured.
- [ ] Quota/cgroup enforcement verified on a test account.
- [ ] Certificate auto-renewal verified with `certbot renew --dry-run`.
- [ ] Log rotation configured for nginx, mail, PHP and the API journal.
- [ ] An alerting target exists for `/healthz`, failed services, disk > 85%.

## Security posture

Implemented:

- Argon2id password hashing; TOTP 2FA with recovery codes; session revocation.
- HttpOnly/SameSite session cookies; CSRF double-submit; secure cookies in
  production (configurable only for explicit local HTTP testing).
- Server-side RBAC for admin/reseller/client, account ownership checks and
  per-operation agent authorization.
- HMAC-signed agent requests with timestamp, nonce, body hash and replay cache.
- Input validation with Zod; path traversal, SQL identifier injection and shell
  injection guards; operations use argument arrays rather than a shell.
- Login throttling/lockout, security events, append-only hash-chained audit log.
- nginx security headers via Helmet, HSTS in production, `server_tokens off`.
- Secrets encrypted with AES-256-GCM using `ENCRYPTION_KEY`; no secrets in the
  audit payload.
- Redis-backed distributed rate limiting with `skipOnError` so a cache outage
  does not take the panel down.

Limits and residual risk:

- The agent is root by necessity. Isolate node 8443 on a private network; a
  compromised control plane can perform any agent operation.
- Account provisioning/termination is serialized by a PostgreSQL advisory lock,
  so multiple API replicas cannot mutate the same account concurrently.
- Webmail uses IMAPS with a per-mailbox password and disables certificate
  verification for node-local self-signed IMAP certificates. On public nodes,
  install a trusted mail certificate and tighten the IMAP TLS policy.
- A Redis outage degrades rate limits but does not block requests; the advisory
  lock remains available through PostgreSQL.
- No external penetration test or sustained load test has been performed yet.
- No WAF rule marketplace, malware daemon or groupware server is bundled.
- Backups are not immutable; protect the backup destination and test restores.

## Performance and reliability

- Four job workers, node polling, backup scheduler and certificate renewal run
  in the API process; all are non-blocking and stop cleanly on SIGTERM.
- Database pool: 20 connections; API request timeout is governed by Fastify and
  the reverse proxy (600s for uploads/backups).
- Redis is used by the rate limiter; a Redis outage degrades limits but does not
  block requests.
- PHP-FPM pools are per account and validate the system user before reload.
- Provisioning and termination are serialized per account; terminated accounts
  cannot be reactivated by an in-flight provision.

## Recommended next steps before general availability

1. Load test 50–100 concurrent accounts and a 1–5 GB file upload.
2. Run an external penetration test and a mail-deliverability audit.
3. Implement migration/transfer and full-server backup.
4. Add a second API instance and verify the PostgreSQL advisory lock and job
   workers under concurrent load.
5. Package ClamAV/SpamAssassin/ModSecurity as optional node profiles.
6. Add CalDAV/CardDAV if groupware is a product requirement.
