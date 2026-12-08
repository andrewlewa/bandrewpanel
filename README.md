# BPanel

**Multi-node hosting control panel.** A Node.js control plane with a Rust node agent, built for Debian/Ubuntu fleets.

![BPanel dashboard](docs/assets/dashboard.png)

BPanel manages hosting accounts, websites, DNS, mail, databases, SSL, backups, files and resources from one auditable panel. The control plane never runs privileged server commands itself: every node operation is signed and sent to the Rust agent running on that node.

> BPanel is an independent product. It is not affiliated with, endorsed by, or derived from any commercial hosting panel vendor.

---

## Architecture

```
┌──────────────────────────────┐        signed HTTP (HMAC + nonce)
│  BPanel Admin / Client UI    │  ───────────────────────────────┐
│  React + TypeScript          │                                 │
└──────────────┬───────────────┘                                 │
               │ /api/v1                                         │
┌──────────────▼───────────────┐        ┌────────────────────────▼─────────────┐
│  Control plane (Node/Fastify)│        │  BPanel Node Agent (Rust/axum)       │
│  • Auth, RBAC, CSRF, 2FA     │        │  • users, quota, cgroups             │
│  • PostgreSQL state          │        │  • nginx + PHP-FPM pools             │
│  • Jobs, audit chain         │        │  • BIND zones + DNSSEC               │
│  • Node poller / metrics     │        │  • Postfix + Dovecot + Sieve         │
└──────────────┬───────────────┘        │  • PostgreSQL / MariaDB              │
               │                        │  • files, cron, backups, firewall    │
        ┌──────▼──────┐                 └──────────────────────────────────────┘
        │ PostgreSQL  │                          ▲            ▲
        └─────────────┘                 node 2 ──┘   node 3 ──┘
```

- **Control plane** — `apps/api` (Fastify, Zod, PostgreSQL) and `apps/web` (React, Vite, Tailwind).
- **Node agent** — `crates/agent`, a root service exposing a small operation protocol (`sites.*`, `dns.*`, `mail.*`, `db.*`, `users.*`, `backup.*`, …).
- **Shared contracts** — `packages/shared` for Zod schemas used by both sides.
- **Database migrations** — `db/migrations`, applied automatically on API start.

## Feature highlights

| Area | What works |
| --- | --- |
| Accounts | create, suspend, unsuspend, terminate, change package, change password, impersonate, usage reconciliation |
| Packages | disk/bandwidth/process limits, mailbox/database/domain/FTP/cron quotas, PHP versions, feature lists |
| Nodes | registration, signed agent calls, health/metrics polling, service control, process manager, logs, reboot |
| Websites | nginx vhosts, PHP-FPM selection, PHP INI overrides, redirects, directory privacy, custom error pages, MIME types, hotlink/leech rules |
| DNS | zone editor (A/AAAA/CNAME/MX/TXT/SRV/CAA/DMARC), validation with `named-checkzone`, DNSSEC toggle, propagation lookup |
| Mail | virtual domains/mailboxes, aliases, quotas, DKIM, deliverability checks, Sieve filters, autoresponders, queue control |
| Databases | PostgreSQL and MariaDB databases, owners, extra users and grants, remote hosts, dumps, optimize |
| SSL | Let’s Encrypt (webroot), self-signed, certificate install, renewal, force HTTPS |
| Files | browse, upload/download, edit, copy/move/rename, chmod, compress/extract, search, trash and restore |
| Backups | on-demand and scheduled, checksums, retention, restore |
| Security | Argon2id, TOTP 2FA, session/CSRF, login throttling, IP blocking (nftables), SSH keys, audit hash chain, malware scan hooks |
| Developer | Git checkouts/pulls, WordPress installer and manager, command runner scoped to the hosting user |
| Monitoring | node metrics, per-account usage, service health, resource history |

See [`docs/FEATURES.md`](docs/FEATURES.md) for the detailed matrix and integration boundaries.

## Install

The repository is private. From a machine with access, copy the checkout to the
server and run the installer there:

```bash
rsync -az --exclude node_modules --exclude target --exclude .git \
  ./ root@server:/root/bpanel-src/

ssh root@server \
  'BPANEL_SOURCE_DIR=/root/bpanel-src BPANEL_DOMAIN=panel.example.com \
   BPANEL_ADMIN_EMAIL=you@example.com bash /root/bpanel-src/install.sh'
```

The installer provisions PostgreSQL, Redis, nginx, BIND, Postfix, Dovecot,
MariaDB, PHP-FPM, the Rust agent and the control plane, then creates the first
node and writes the admin password to `/root/.bpanel-credentials` (`0600`).
Pass `--panel` or `--agent` (or set `BPANEL_MODE`) to install only one half on a
separate host.
See [`docs/INSTALL.md`](docs/INSTALL.md) for the install modes, manual install,
upgrades and node enrollment, and
[`docs/PRODUCTION-READINESS.md`](docs/PRODUCTION-READINESS.md)
for the go-live checklist.

If the repository is made public later, the raw one-line form is:

```bash
curl -fsSL https://raw.githubusercontent.com/andrewlewa/bandrewpanel/refs/heads/main/install.sh \
  | sudo env BPANEL_DOMAIN=panel.example.com BPANEL_ADMIN_EMAIL=you@example.com bash
```

## Quick start (development)

Requirements: Node.js 22+, pnpm 12+, PostgreSQL 16+, Redis 7+, Rust stable, and a
Debian/Ubuntu host for the agent (nginx, BIND, Postfix, Dovecot, MariaDB/PostgreSQL).

```bash
git clone https://github.com/andrewlewa/bandrewpanel.git
cd bandrewpanel
cp .env.example .env            # set DATABASE_URL, ENCRYPTION_KEY, SESSION_SECRET
pnpm install
createdb bpanel                 # or use the connection string in DATABASE_URL
pnpm db:migrate
pnpm db:seed                    # prints generated demo credentials once
pnpm dev                        # API :7000 + Vite :5173
```

Generate secrets:

```bash
openssl rand -base64 32   # ENCRYPTION_KEY
openssl rand -hex 32      # SESSION_SECRET
```

Redis is optional in development. Set `REDIS_URL=redis://127.0.0.1:6379` to use
it as the shared rate-limit store; `/healthz` reports both PostgreSQL and Redis.

### Build the agent

```bash
cargo build --release -p bpanel-agent
sudo install -m 0755 target/release/bpanel-agent /usr/local/bin/bpanel-agent
sudo mkdir -p /etc/bpanel
sudo cp infra/agent.toml.example /etc/bpanel/agent.toml
sudo systemctl enable --now bpanel-agent
```

The agent listens on `127.0.0.1:8443` by default. Put it behind a private network or a TLS reverse proxy; node secrets are stored encrypted in the control plane.

### Tests

```bash
pnpm typecheck
pnpm test                 # control-plane unit tests
cargo test -p bpanel-agent
BPANEL_PASSWORD='…' pnpm e2e
```

CI runs typecheck, build, unit tests, Rust formatting/tests, a migrated PostgreSQL instance and the API smoke test. Release tags build the agent tarball and publish a container image to GHCR.

## Multi-node

1. Create a node in **Admin → Nodes** and copy its secret.
2. Install the agent on the target host with that secret (or enroll through a one-time token).
3. Assign roles (`web`, `mail`, `dns`, `db`, `backup`) and mark a default node.
4. Create accounts against a node; each operation is routed by `accounts.node_id`.

The control plane keeps state in PostgreSQL, so it can run separately from every hosting node.

## Security model

- Passwords are hashed with Argon2id; mailbox and database passwords use SHA-512 crypt where the underlying service requires it.
- Session cookies are HttpOnly/SameSite, backed by a server-side session with idle and absolute expiry.
- Every mutation requires a double-submit CSRF token; API tokens are hashed and scoped.
- Agent requests are HMAC-signed over method, path, timestamp, nonce and body hash, with a 5-minute clock window and replay cache.
- All privileged operations are validated by allow-lists and run without a shell where possible; path traversal and identifier injection are rejected.
- Audit entries form a SHA-256 hash chain and can be verified from the Audit Log.

Report vulnerabilities privately — see [`SECURITY.md`](SECURITY.md).

## Repository layout

```
apps/api            Fastify control plane + migrations + seed
apps/web            React panel (admin, reseller, client)
packages/shared     Shared Zod schemas and constants
crates/agent        Rust node agent and operation modules
db/migrations       PostgreSQL schema
e2e                 API smoke tests
docs                Install, operations, API, design and feature audit
infra               systemd units and agent config examples
.github/workflows   CI and release pipelines
install.sh          One-line Debian/Ubuntu installer
```

## Documentation

- [Install and upgrade](docs/INSTALL.md)
- [Operations runbook](docs/OPERATIONS.md)
- [API and webhooks](docs/API.md)
- [Design system](docs/DESIGN.md)
- [Feature audit and open gaps](docs/FEATURE-AUDIT.md)
- [Production readiness](docs/PRODUCTION-READINESS.md)
- [Feature matrix](docs/FEATURES.md)
- [Architecture](docs/ARCHITECTURE.md)

## License

AGPL-3.0-only. See [`LICENSE`](LICENSE).
