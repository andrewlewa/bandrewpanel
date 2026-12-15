# Installing BPanel

BPanel is a multi-node hosting control plane. The installer has three modes:

| Mode | Flag / env | What it installs |
| --- | --- | --- |
| Panel | `--panel`, `BPANEL_MODE=panel` | Control plane only: Node.js/pnpm, PostgreSQL, Redis, nginx, certbot, `apps/api` and `apps/web`, migrations and `bpanel-api` |
| Agent | `--agent`, `BPANEL_MODE=agent` | Node services only: nginx edge, PHP-FPM, mail, DNS, FTP, quota, the Rust toolchain and `bpanel-agent` |
| Both | `--both`, `BPANEL_MODE=both` | Panel plus agent on one host, with the local node registered at `127.0.0.1` (default) |

Without a flag on a terminal the installer shows a numbered menu (1 panel,
2 agent, 3 both, default 3). A non-interactive run (`curl … | bash`) keeps the
historical default, `both`, so existing one-liners still work. `--help` prints
usage.

The mode decides which services exist on the host:

- **Panel mode** never installs PHP, mail, DNS, FTP, quota, WP-CLI or the Rust
  agent. It does not write `/etc/bpanel/agent.toml` and does not register a node.
- **Agent mode** never installs PostgreSQL/Redis for the panel, never builds the
  API/web bundles, never runs migrations and never bootstraps an admin. It does
  not need the panel to be reachable during installation; its identity comes
  from environment variables.

## Requirements

- Debian 12/13 or Ubuntu 24.04/26.04, root access, systemd
- A hostname with an A/AAAA record pointing at the server (for HTTPS); only
  required for panel and both modes
- At least 1 GB RAM with 2 GB swap for a pilot, 2 GB+ RAM recommended; 10 GB free disk
- Ports 80/443 open to users; 8443 reachable only from the control plane. Open the
  mail, DNS and FTP ports only when those features are exposed. FTP passive mode
  uses TCP 40000–40100.

## Private repository

The repository is private. Copy the checkout to the target host and run the
installer with `BPANEL_SOURCE_DIR`:

```bash
rsync -az --exclude node_modules --exclude target --exclude .git \
  ./ root@server:/root/bpanel-src/

ssh root@server \
  'BPANEL_SOURCE_DIR=/root/bpanel-src BPANEL_MODE=panel \
   BPANEL_DOMAIN=panel.example.com BPANEL_ADMIN_EMAIL=you@example.com \
   bash /root/bpanel-src/install.sh --panel'
```

`BPANEL_SOURCE_DIR` is supported in every mode; the rest of the examples use the
one-line form, which needs a public repository. When the script runs from a
checkout that contains `Cargo.toml` and `apps/api`, that directory is used
automatically, so re-running from `/root/bpanel-src` does not clone over it.

## Panel-only install

Installs the control plane and nothing that customer sites need:

```bash
curl -fsSL https://raw.githubusercontent.com/andrewlewa/bandrewpanel/refs/heads/main/install.sh \
  | sudo env BPANEL_DOMAIN=panel.example.com BPANEL_ADMIN_EMAIL=you@example.com bash -s -- --panel
```

The first administrator password is written to `/root/.bpanel-credentials`
(mode `0600`) and is marked for change on first login. Nothing sensitive is
printed in the installer log. Nodes are added afterwards from **Nodes → Add
node**; see [Adding a node](#adding-a-node).

## Agent-only install

Installs the node services and the agent, without PostgreSQL, Redis or any
control-plane build. The panel does not need to be reachable while this runs.

```bash
curl -fsSL https://raw.githubusercontent.com/andrewlewa/bandrewpanel/refs/heads/main/install.sh \
  | sudo env BPANEL_MODE=agent \
      BPANEL_NODE_ID=11111111-2222-3333-4444-555555555555 \
      BPANEL_NODE_SECRET=PASTE_FROM_PANEL \
      BPANEL_PANEL_URL=https://panel.example.com \
      BPANEL_AGENT_BIND=10.8.0.2:8443 bash
```

| Variable | Required | Meaning |
| --- | --- | --- |
| `BPANEL_NODE_ID` | yes | Node id from the panel; written to `agent.toml` and printed at the end |
| `BPANEL_NODE_SECRET` | no | Node secret from the panel; written to `agent.toml` (mode `0600`) |
| `BPANEL_PANEL_URL` | no | Control-plane URL, stored as `panel_url` |
| `BPANEL_AGENT_BIND` | no | Agent listen address, default `127.0.0.1:8443` |
| `BPANEL_DOMAIN` | no | Stored as `panel_domain` on the node |

If `BPANEL_NODE_SECRET` is empty the installer generates one and prints it once,
clearly marked, so it can be pasted into the panel. Re-running keeps the secret
already present in `/etc/bpanel/agent.toml`. A secret that was supplied through
the environment is never printed or overwritten. Secrets must be at least 24
characters; the agent rejects anything shorter.

The default bind is loopback, which only the panel host can reach. On a separate
node set `BPANEL_AGENT_BIND` to the WireGuard or private address, for example
`10.8.0.2:8443`, and allow port 8443 only from the panel.

On agent and both hosts the interactive installer asks whether to install two
optional components:

- **WP-CLI** for WordPress management (`BPANEL_INSTALL_WP_CLI=1` to pre-answer yes)
- **ClamAV inbound mail scanning** (`BPANEL_MAIL_AV=1` to pre-answer yes)

It also detects the PHP-FPM versions available from the host's package
repositories and prompts which ones to install. Pre-answer with
`BPANEL_PHP_VERSIONS=8.3,8.4`; the panel detects the installed set per node and
only offers those versions in account, domain and package forms. Set
`BPANEL_PHP_REPO=ondrej` to add the ondrej/php PPA first, which makes PHP 7.4
through 8.5 installable when the distro only ships one version; requested
versions that are not installable are skipped rather than failing the run.

ClamAV needs roughly 700 MB of RAM and downloads its signature database during
installation. On a 1 GB pilot host leave it off until the host is upgraded.
When enabled, infected messages are rejected at the Milter boundary, before
Dovecot stores them.

The installer provisions nginx as the default web server for a new node. Nodes
can use the recommended nginx-edge + OpenLiteSpeed backend after installation;
OpenLiteSpeed is not installed by this script. See [OPENLITESPEED.md](OPENLITESPEED.md)
for the supported layout, cutover, `.htaccess` validation and certificate steps.

## Single-host install (both)

This is the default and matches earlier releases: panel plus agent on one host,
with the local node registered at `127.0.0.1` and port `8443`.

```bash
curl -fsSL https://raw.githubusercontent.com/andrewlewa/bandrewpanel/refs/heads/main/install.sh \
  | sudo env BPANEL_DOMAIN=panel.example.com BPANEL_ADMIN_EMAIL=you@example.com bash
```

Add `--both` / `BPANEL_MODE=both` to make the choice explicit.

With both mode the installer:

1. installs PostgreSQL, Redis, nginx, BIND, Postfix, Dovecot, MariaDB, PHP-FPM,
   certbot and the build toolchain;
2. creates the `bpanel` system user, `/opt/bpanel`, `/etc/bpanel` and
   `/var/lib/bpanel`;
3. builds the Node.js control plane and Rust agent from source;
4. creates a local PostgreSQL role/database and generates all secrets;
5. applies migrations and creates the local node;
6. requests a Let's Encrypt certificate and enables HTTPS;
7. enables `bpanel-api` and `bpanel-agent` under systemd.

Panel mode runs steps 1–4 and 6–7 with only the control-plane packages, skips
the local node and the agent. Agent mode runs the hosting half of step 1, builds
and starts only `bpanel-agent`, and writes its config from the environment.

### Local HTTP test only

Do not use this for production. It binds nginx to loopback and uses insecure
cookies so the panel can be reached through an SSH tunnel. It applies to panel
and both modes:

```bash
curl -fsSL https://raw.githubusercontent.com/andrewlewa/bandrewpanel/refs/heads/main/install.sh \
  | sudo env BPANEL_ALLOW_HTTP=1 bash
# then
ssh -L 8080:127.0.0.1:8080 user@server
# open http://127.0.0.1:8080
```

## Manual install

Panel host:

```bash
git clone https://github.com/andrewlewa/bandrewpanel.git /opt/bpanel
cd /opt/bpanel
corepack enable
pnpm install --frozen-lockfile
pnpm build
```

Agent host:

```bash
git clone https://github.com/andrewlewa/bandrewpanel.git /opt/bpanel
cd /opt/bpanel
cargo build --release -p bpanel-agent
sudo install -m 0755 target/release/bpanel-agent /usr/local/bin/bpanel-agent
```

Create `/etc/bpanel/api.env` on the panel host from `.env.example`; at minimum set:

```env
NODE_ENV=production
PUBLIC_URL=https://panel.example.com
DATABASE_URL=postgres://bpanel:...@127.0.0.1:5432/bpanel
REDIS_URL=redis://127.0.0.1:6379
ENCRYPTION_KEY=...       # openssl rand -base64 32
SESSION_SECRET=...       # openssl rand -hex 32
BOOTSTRAP_ADMIN_EMAIL=you@example.com
BOOTSTRAP_ADMIN_PASSWORD=...
COOKIE_SECURE=true
```

Install the units and start the services — `bpanel-api` on the panel host,
`bpanel-agent` on the node:

```bash
sudo install -m 0644 infra/bpanel-api.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now bpanel-api
```

```bash
sudo install -m 0644 infra/bpanel-agent.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now bpanel-agent
```

Apply migrations explicitly if the API cannot start:

```bash
cd /opt/bpanel
set -a
. /etc/bpanel/api.env
set +a
node apps/api/dist/scripts/migrate.js
```

## Adding a node

1. In the panel open **Nodes → Add node**. Copy the node id and secret the panel
   shows, or generate a secret with agent mode and paste that instead.
2. On the target host, run the agent installer:

```bash
curl -fsSL https://raw.githubusercontent.com/andrewlewa/bandrewpanel/refs/heads/main/install.sh \
  | sudo env BPANEL_MODE=agent \
      BPANEL_NODE_ID=NODE_ID \
      BPANEL_NODE_SECRET=NODE_SECRET \
      BPANEL_PANEL_URL=https://panel.example.com \
      BPANEL_AGENT_BIND=10.8.0.2:8443 bash
```

   The installer prints the node id, the bind address and, when it generated the
   secret, the secret itself. Paste that value into the panel if the panel did
   not generate one. Alternatively, write `/etc/bpanel/agent.toml` by hand and
   `systemctl enable --now bpanel-agent`:

```toml
node_id = "NODE_ID"
secret = "NODE_SECRET"
bind = "0.0.0.0:8443"
panel_url = "https://panel.example.com"
```

   Keep the file at mode `0600`.

3. In the panel fill in the node: address (public or WireGuard IP), port `8443`,
   node id and secret, then run **Test connection** on the node row.
4. Restrict port 8443 to the panel's IP with a firewall. Prefer a private
   network between the control plane and nodes. The agent protocol is HMAC-signed,
   but it should never be exposed to the public internet.

Agent TLS is configured per node, not globally: one node's certificate or tunnel
must not affect another node. See [AGENT-TLS.md](AGENT-TLS.md) before enabling
TLS on a node.

## TLS and DNS

- Point `panel.example.com` at the panel server before running the installer.
- The installer uses certbot's nginx plugin with HTTP-01. If DNS is not ready,
  it prints a warning and leaves the panel on HTTP; fix DNS and run the command
  it prints.
- Set `dns.ns1`, `dns.ns2` and `ssl.acme_email` in **Settings → Server** after
  installation.
- For certificate renewal, keep port 80 reachable; the API renews certificates
  within 30 days of expiry every six hours.
- The agent installs a catch-all nginx vhost (`00-bpanel-default.conf`). Hosts
  without their own certificate are rejected instead of falling through to the
  panel certificate and UI. Issue a certificate for each new site from
  **SSL/TLS** before pointing users at its HTTPS URL.
- Agent transport TLS is decided per node (`docs/AGENT-TLS.md`); the panel
  certificate is never reused for the agent listener.

## Upgrades

Panel host:

```bash
cd /opt/bpanel
git pull --ff-only
pnpm install --frozen-lockfile
pnpm build
sudo systemctl restart bpanel-api
```

Agent host:

```bash
cd /opt/bpanel
git pull --ff-only
cargo build --release -p bpanel-agent
sudo install -m 0755 target/release/bpanel-agent /usr/local/bin/bpanel-agent
sudo systemctl restart bpanel-agent
```

A both-mode host runs both blocks. Migrations run automatically when the API
starts. Back up the database first:

```bash
sudo -u postgres pg_dump bpanel | gzip > /root/bpanel-$(date +%F).sql.gz
```

## Uninstall

This removes the panel services and application files but deliberately leaves
hosting accounts under `/home` and mail under `/var/vmail`. Remove only the parts
that apply to the mode installed on the host:

```bash
sudo systemctl disable --now bpanel-api bpanel-agent
sudo rm -f /etc/systemd/system/bpanel-api.service /etc/systemd/system/bpanel-agent.service
sudo rm -rf /opt/bpanel /etc/bpanel
sudo -u postgres dropdb bpanel     # panel and both modes
sudo -u postgres dropuser bpanel   # panel and both modes
```

Review `/etc/nginx/sites-enabled`, BIND zones and mail maps separately before
removing hosting services.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| API not healthy | `journalctl -u bpanel-api -n 100 --no-pager`; check `/etc/bpanel/api.env` |
| Redis shows false in `/healthz` | `systemctl status redis-server`; `redis-cli ping` |
| `Cannot get uid for user` in PHP-FPM | remove the orphan pool under `/etc/php/*/fpm/pool.d/bpanel-*.conf`, then `php-fpm<version> -t` |
| Agent offline | `systemctl status bpanel-agent`; confirm `node_id` and `secret` in `/etc/bpanel/agent.toml`; test 8443 from the panel host |
| Agent mode failed before writing config | `BPANEL_NODE_ID` is required; the secret is generated only when no `agent.toml` exists |
| Certificate issuance failed | confirm the A record, port 80, then `certbot --nginx -d panel.example.com --redirect` |
| Secure cookie login loop | `PUBLIC_URL` and `COOKIE_SECURE` must match the actual scheme |