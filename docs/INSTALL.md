# Installing BPanel

BPanel is a multi-node hosting control plane. A single host install includes the
control plane, PostgreSQL, Redis, the node agent and the hosting stack. Additional
nodes run only the agent.

## Requirements

- Debian 12/13 or Ubuntu 24.04/26.04, root access, systemd
- A hostname with an A/AAAA record pointing at the server (for HTTPS)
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
  'BPANEL_SOURCE_DIR=/root/bpanel-src BPANEL_DOMAIN=panel.example.com \
   BPANEL_ADMIN_EMAIL=you@example.com bash /root/bpanel-src/install.sh'
```

The interactive installer asks whether to install two optional components:

- **WP-CLI** for WordPress management (`BPANEL_INSTALL_WP_CLI=1` to pre-answer yes)
- **ClamAV inbound mail scanning** (`BPANEL_MAIL_AV=1` to pre-answer yes)

It also detects the PHP-FPM versions available from the host's package
repositories and prompts which ones to install. Pre-answer with
`BPANEL_PHP_VERSIONS=8.3,8.4`; the panel detects the installed set per node and
only offers those versions in account, domain and package forms.

ClamAV needs roughly 700 MB of RAM and downloads its signature database during
installation. On a 1 GB pilot host leave it off until the host is upgraded.
When enabled, infected messages are rejected at the Milter boundary, before
Dovecot stores them.

If the repository is public, the one-line form also works:

```bash
curl -fsSL https://raw.githubusercontent.com/andrewlewa/bandrewpanel/refs/heads/main/install.sh \
  | sudo env BPANEL_DOMAIN=panel.example.com BPANEL_ADMIN_EMAIL=you@example.com bash
```

The installer:

1. installs PostgreSQL, Redis, nginx, BIND, Postfix, Dovecot, MariaDB, PHP-FPM,
   certbot and the build toolchain;
2. creates the `bpanel` system user, `/opt/bpanel`, `/etc/bpanel` and
   `/var/lib/bpanel`;
3. builds the Node.js control plane and Rust agent from source;
4. creates a local PostgreSQL role/database and generates all secrets;
5. applies migrations and creates the first node;
6. requests a Let's Encrypt certificate and enables HTTPS;
7. enables `bpanel-api` and `bpanel-agent` under systemd.

The first administrator password is written to `/root/.bpanel-credentials`
(mode `0600`) and is marked for change on first login. Nothing sensitive is
printed in the installer log.

The installer provisions nginx as the default web server for a new node. Nodes can use the
recommended nginx-edge + OpenLiteSpeed backend after installation; see
[OPENLITESPEED.md](OPENLITESPEED.md) for the supported layout, cutover, `.htaccess` validation
and certificate steps.

### Local HTTP test only

Do not use this for production. It binds nginx to loopback and uses insecure
cookies so the panel can be reached through an SSH tunnel:

```bash
curl -fsSL https://raw.githubusercontent.com/andrewlewa/bandrewpanel/refs/heads/main/install.sh \
  | sudo env BPANEL_ALLOW_HTTP=1 bash
# then
ssh -L 8080:127.0.0.1:8080 user@server
# open http://127.0.0.1:8080
```

## Manual install

```bash
git clone https://github.com/andrewlewa/bandrewpanel.git /opt/bpanel
cd /opt/bpanel
corepack enable
pnpm install --frozen-lockfile
pnpm build
cargo build --release -p bpanel-agent
```

Create `/etc/bpanel/api.env` from `.env.example`; at minimum set:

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

Install the units and start the services:

```bash
sudo install -m 0644 infra/bpanel-api.service /etc/systemd/system/
sudo install -m 0644 infra/bpanel-agent.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now bpanel-api bpanel-agent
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

1. In **Nodes**, create a node and copy the generated install snippet.
2. On the target host, install the agent:

```bash
curl -fsSL https://panel.example.com/install-agent.sh | sudo bash
sudo mkdir -p /etc/bpanel
sudo tee /etc/bpanel/agent.toml >/dev/null <<'EOF'
node_id = "NODE_ID"
secret = "NODE_SECRET"
bind = "0.0.0.0:8443"
panel_url = "https://panel.example.com"
EOF
sudo chmod 600 /etc/bpanel/agent.toml
sudo systemctl enable --now bpanel-agent
```

3. Restrict port 8443 to the panel's IP with a firewall. Prefer a private
   network between the control plane and nodes. The agent protocol is HMAC-signed,
   but it should never be exposed to the public internet.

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

## Upgrades

```bash
cd /opt/bpanel
git pull --ff-only
pnpm install --frozen-lockfile
pnpm build
cargo build --release -p bpanel-agent
sudo install -m 0755 target/release/bpanel-agent /usr/local/bin/bpanel-agent
sudo systemctl restart bpanel-api bpanel-agent
```

Migrations run automatically when the API starts. Back up the database first:

```bash
sudo -u postgres pg_dump bpanel | gzip > /root/bpanel-$(date +%F).sql.gz
```

## Uninstall

This removes the panel services and application files but deliberately leaves
hosting accounts under `/home` and mail under `/var/vmail`:

```bash
sudo systemctl disable --now bpanel-api bpanel-agent
sudo rm -f /etc/systemd/system/bpanel-api.service /etc/systemd/system/bpanel-agent.service
sudo rm -rf /opt/bpanel /etc/bpanel
sudo -u postgres dropdb bpanel
sudo -u postgres dropuser bpanel
```

Review `/etc/nginx/sites-enabled`, BIND zones and mail maps separately before
removing hosting services.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| API not healthy | `journalctl -u bpanel-api -n 100 --no-pager`; check `/etc/bpanel/api.env` |
| Redis shows false in `/healthz` | `systemctl status redis-server`; `redis-cli ping` |
| `Cannot get uid for user` in PHP-FPM | remove the orphan pool under `/etc/php/*/fpm/pool.d/bpanel-*.conf`, then `php-fpm<version> -t` |
| Agent offline | `systemctl status bpanel-agent`; confirm `node_id` and `secret` in `/etc/bpanel/agent.toml` |
| Certificate issuance failed | confirm the A record, port 80, then `certbot --nginx -d panel.example.com --redirect` |
| Secure cookie login loop | `PUBLIC_URL` and `COOKIE_SECURE` must match the actual scheme |
