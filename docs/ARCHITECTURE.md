# Architecture

## Control plane

`apps/api` is a Fastify application with a PostgreSQL connection pool and an optional Redis client. It owns all durable state: users, sessions, accounts, packages, nodes, DNS zones, mail metadata, databases, backups, jobs, audit logs and settings.

- **Authentication** — Argon2id password hashes, server-side sessions, TOTP 2FA, recovery codes, API tokens (hashed).
- **Authorization** — role checks plus account scoping (`admin`, `reseller`, `client`). Every account-scoped route resolves the account through `resolveAccount`, never by trusting an ID from the client.
- **Validation** — Zod schemas on every route, shared schemas in `packages/shared`.
- **Durability** — migrations run at startup in filename order; jobs are persisted and picked up by a worker pool.
- **Rate limiting** — `@fastify/rate-limit` uses Redis when `REDIS_URL` is set; a cache outage degrades to per-process limits instead of blocking the panel.
- **Concurrency** — provisioning and termination are serialized per account; the current lock is process-local (replace with a distributed lease before running multiple API replicas).
- **Observability** — structured Pino logs, security events, audit hash chain, node resource samples.

## Node agent

`crates/agent` is an axum service running as root on each hosting node. It exposes a compact operation protocol:

```
POST /v1/op        { op: "sites.create", params: { … } }
POST /v1/upload    multipart file upload
GET  /v1/download  file download
GET  /v1/ping
```

Authentication uses `x-bpanel-node`, `x-bpanel-timestamp`, `x-bpanel-nonce` and `x-bpanel-signature`. The signature is HMAC-SHA256 over:

```
node_id \n timestamp \n nonce \n sha256(body)
```

Timestamps must be within ±5 minutes and nonces are cached to reject replays. Requests are never executed through a shell when an argv form is possible.

Operation groups:

| Prefix | Responsibility |
| --- | --- |
| `system.*` | metrics, processes, services, logs, APT packages, updates, hostname/time, disk usage, command runner |
| `users.*` | system users, limits, quota, SSH keys, suspend |
| `sites.*` | nginx vhosts, PHP-FPM pools, redirects, privacy, error pages, MIME, SSL install/issue |
| `dns.*` | BIND zones, validation, DNSSEC |
| `mail.*` | Postfix/Dovecot virtual mail, DKIM, Sieve filters, autoresponders, queue |
| `db.*` | PostgreSQL/MariaDB databases, users, grants, remote hosts, dumps |
| `files.*` | account-scoped file operations, trash, archives |
| `cron.*`, `backup.*` | crontabs, archives, restore |
| `ftp.*`, `firewall.*`, `apps.*` | vsftpd, nftables, systemd app units |
| `wp.*`, `git.*` | WordPress CLI and Git operations |

## Webhooks and webmail

- `lib/hooks.ts` delivers admin-managed webhooks from the audit trail with an
  HMAC-SHA256 signature and a six-second timeout. Delivery failures are recorded
  on the hook row and never fail the original operation.
- `routes/webmail.ts` connects directly to the mailbox's IMAPS endpoint and the
  node's submission port. Mailbox passwords are decrypted per request and never
  cached in browser storage.

## Multi-node routing

`nodes` rows carry `roles`, `status`, `agent_port`, `scheme`, encrypted `secret_enc`, metrics and heartbeat. Accounts reference a node. Website, mail, database and DNS operations use the account's node; DNS zones without an account fall back to the default DNS node. The poller updates node status and metrics every 30 seconds.

## Provisioning

`lib/provision.ts` orchestrates account creation as idempotent steps:

1. system user and home directories (with web group traversal);
2. nginx vhost and PHP-FPM pool;
3. DNS zone with default records;
4. mail domain and mailbox maps;
5. optional database, application and SSL steps.

Each step is recorded in `accounts.provision_steps`. Re-running provisioning reconciles existing resources instead of duplicating them.

## Threat model boundaries

- The control plane is internet-facing; the agent is not.
- The agent trusts the control plane after HMAC verification, so the node secret is the highest-value credential. Rotate it from the Nodes page.
- Hosting users are isolated with per-account system users, PHP-FPM pools, open_basedir, nginx roots and optional cgroup limits. Kernel-level quota requires a filesystem mounted with project quota.
- Email and database credentials are encrypted with `ENCRYPTION_KEY`. Changing that key requires re-encrypting secrets.
