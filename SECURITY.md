# Security policy

## Reporting

Email the maintainer privately. Do not open a public issue for a vulnerability that could expose customer data or node root access. Include reproduction steps and the affected version.

## Hardening checklist

- Set unique `ENCRYPTION_KEY` and `SESSION_SECRET` values; never reuse the example values.
- Run the API behind TLS. Set `PUBLIC_URL` to the HTTPS origin and enable HSTS in production.
- Keep the agent on a private network or a mutually authenticated tunnel. Rotate node secrets after staff changes.
- Use a dedicated PostgreSQL role with access only to the `bpanel` database.
- Restrict SSH to keys, disable password authentication for hosting users, and keep the panel’s command runner account-scoped.
- Back up PostgreSQL and `/etc/bpanel` together; node state includes mail/DNS metadata.
- Apply OS updates from **Admin → Nodes → Updates** and review the audit log.

## Implemented controls

- Argon2id password hashing, strong password policy, login throttling and lockout.
- Server-side sessions with idle/absolute expiry, HttpOnly/SameSite cookies and CSRF double-submit tokens.
- TOTP 2FA and single-use recovery codes.
- API tokens stored as SHA-256 hashes with scopes and optional expiry.
- HMAC-signed agent calls with timestamp window, nonce replay cache and constant-time comparisons.
- Strict path validation and account-home containment for file, backup and repository operations.
- Allow-listed nginx/BIND/Postfix configuration generation; services are tested (`nginx -t`, `named-checkzone`, `postfix check`, `dovecot -n`) before reload.
- Audit hash chain with verification endpoint.
- Role and account scoping on every data route, including reseller boundaries.
- nftables IP blocking and login-attempt monitoring.

## Known limitations

- The command runner executes arbitrary commands as the hosting user by design; it is not a root shell.
- Optional integrations (SpamAssassin/Rspamd, ModSecurity, ImageMagick) inherit the security posture of those packages.
- Filesystem quota is enforced only when the node’s filesystem is mounted with project quota; the capability probe reports this.
