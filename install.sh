#!/usr/bin/env bash
# BPanel one-line installer for Debian/Ubuntu.
#
#   curl -fsSL https://raw.githubusercontent.com/andrewlewa/bandrewpanel/refs/heads/main/install.sh \
#     | sudo env BPANEL_DOMAIN=panel.example.com BPANEL_ADMIN_EMAIL=you@example.com bash
#
# Environment:
#   BPANEL_DOMAIN          Public panel hostname (A/AAAA record must point here)
#   BPANEL_ADMIN_EMAIL     ACME + bootstrap admin address
#   BPANEL_ADMIN_PASSWORD  Optional; generated and stored in /root/.bpanel-credentials
#   BPANEL_DIR             Install directory (default /opt/bpanel)
#   BPANEL_REF             Git branch/tag (default main)
#   BPANEL_SOURCE_DIR      Copy this local checkout instead of cloning (private installs)
#   BPANEL_INSTALL_WP_CLI  Set to 1 to install WP-CLI without prompting
#   BPANEL_MAIL_AV=1       Install ClamAV mail scanning without prompting
#   BPANEL_PHP_VERSIONS    Comma-separated PHP versions, for example 8.3,8.4
#   BPANEL_ALLOW_HTTP=1    Local-only HTTP mode for testing (binds 127.0.0.1:8080)
set -euo pipefail

REPO_URL="${BPANEL_REPO_URL:-https://github.com/andrewlewa/bandrewpanel.git}"
REF="${BPANEL_REF:-main}"
APP_DIR="${BPANEL_DIR:-/opt/bpanel}"
DATA_DIR="/var/lib/bpanel"
ENV_FILE="/etc/bpanel/api.env"
AGENT_FILE="/etc/bpanel/agent.toml"
DOMAIN="${BPANEL_DOMAIN:-}"
ALLOW_HTTP="${BPANEL_ALLOW_HTTP:-0}"
ADMIN_EMAIL="${BPANEL_ADMIN_EMAIL:-admin@bpanel.local}"
PANEL_NAME="${BPANEL_PANEL_NAME:-BPanel}"

if [[ $EUID -ne 0 ]]; then
  echo "BPanel installer must run as root." >&2
  exit 1
fi

if [[ -z "$DOMAIN" && "$ALLOW_HTTP" != "1" ]]; then
  cat >&2 <<'EOF'
Set BPANEL_DOMAIN to the panel hostname. BPanel runs in production mode with
secure cookies, so it needs HTTPS. Example:

  curl -fsSL https://raw.githubusercontent.com/andrewlewa/bandrewpanel/refs/heads/main/install.sh \
    | sudo env BPANEL_DOMAIN=panel.example.com BPANEL_ADMIN_EMAIL=you@example.com bash

For a local-only test over SSH port forwarding, add BPANEL_ALLOW_HTTP=1.
EOF
  exit 1
fi

if [[ -n "$DOMAIN" && ! "$DOMAIN" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]]; then
  echo "BPANEL_DOMAIN is not a valid hostname." >&2
  exit 1
fi

if ! command -v apt-get >/dev/null 2>&1; then
  echo "This installer supports Debian/Ubuntu (apt-get) hosts." >&2
  exit 1
fi
# shellcheck source=/dev/null
. /etc/os-release
case "${ID:-}" in
  ubuntu|debian) ;;
  *) echo "Unsupported distribution: ${ID:-unknown}. Use Debian 12+ or Ubuntu 24.04+." >&2; exit 1 ;;
esac

export DEBIAN_FRONTEND=noninteractive
export DOTENV_CONFIG_QUIET=true
echo "[BPanel] Installing system packages…"
apt-get update -y
apt-get install -y --no-install-recommends \
  curl ca-certificates git build-essential pkg-config libssl-dev jq openssl \
  postgresql redis-server nginx certbot python3-certbot-nginx nftables quota \
  rclone zip unzip rsync ufw fail2ban

# Choose the PHP versions to install. The panel detects the versions that are
# actually present on each node and only offers those in the UI; this prompt
# controls which versions the installer puts on the node.
PHP_VERSIONS="${BPANEL_PHP_VERSIONS:-}"
php_candidates=()
if [[ -z "$PHP_VERSIONS" ]]; then
  mapfile -t php_candidates < <(
    apt-cache pkgnames 2>/dev/null \
      | sed -n 's/^php\([0-9][0-9]*\.[0-9][0-9]*\)-fpm$/\1/p' \
      | sort -V -r \
      | awk '!seen[$0]++'
  )
  default_php="${php_candidates[0]:-}"
  if [[ -z "$default_php" ]]; then
    echo "[BPanel] No PHP-FPM package candidates were found. Add a PHP repository or set BPANEL_PHP_VERSIONS explicitly." >&2
    exit 1
  fi
  if [[ -r /dev/tty ]]; then
    read -r -p "[BPanel] PHP versions to install (comma-separated, available: ${php_candidates[*]:-$default_php}) [$default_php]: " php_answer < /dev/tty || php_answer=""
    PHP_VERSIONS="${php_answer:-$default_php}"
  else
    PHP_VERSIONS="$default_php"
  fi
fi
PHP_VERSIONS="${PHP_VERSIONS//,/ }"
read -r -a PHP_VERSION_LIST <<< "$PHP_VERSIONS"
if [[ ${#PHP_VERSION_LIST[@]} -eq 0 ]]; then
  echo "[BPanel] No PHP versions selected." >&2
  exit 1
fi
php_packages=()
for php_version in "${PHP_VERSION_LIST[@]}"; do
  if [[ ! "$php_version" =~ ^[0-9]+\.[0-9]+$ ]]; then
    echo "[BPanel] Invalid PHP version: $php_version (expected major.minor)." >&2
    exit 1
  fi
  if ! apt-cache show "php${php_version}-fpm" >/dev/null 2>&1; then
    echo "[BPanel] PHP ${php_version} is not available from the configured package repositories." >&2
    echo "[BPanel] Add a PHP repository or choose one of: ${php_candidates[*]:-none}." >&2
    exit 1
  fi
  for extension in fpm cli mysql curl mbstring xml zip gd intl; do
    php_packages+=("php${php_version}-${extension}")
  done
done
echo "[BPanel] PHP packages: ${PHP_VERSION_LIST[*]}"

# Hosting services. Meta packages keep this portable across Ubuntu releases.
apt-get install -y --no-install-recommends \
  bind9 bind9utils postfix dovecot-core dovecot-imapd dovecot-pop3d dovecot-lmtpd dovecot-sieve dovecot-managesieved \
  vsftpd mariadb-server "${php_packages[@]}"

# Optional WP-CLI. The one-line/curl path has no interactive stdin, so it
# defaults to "no" unless BPANEL_INSTALL_WP_CLI=1 is passed.
INSTALL_WP_CLI="${BPANEL_INSTALL_WP_CLI:-}"
if [[ -z "$INSTALL_WP_CLI" ]]; then
  if [[ -r /dev/tty ]]; then
    read -r -p "[BPanel] Install WP-CLI globally for WordPress management? [y/N] " wp_answer < /dev/tty || wp_answer=""
    case "${wp_answer,,}" in
      y|yes) INSTALL_WP_CLI=1 ;;
      *) INSTALL_WP_CLI=0 ;;
    esac
  else
    INSTALL_WP_CLI=0
  fi
fi
if [[ "$INSTALL_WP_CLI" == "1" ]]; then
  if command -v wp >/dev/null 2>&1; then
    echo "[BPanel] WP-CLI is already installed."
  else
    echo "[BPanel] Installing WP-CLI…"
    wp_tmp="$(mktemp -d)"
    if curl -fsSL --proto '=https' --tlsv1.2 \
        https://raw.githubusercontent.com/wp-cli/builds/gh-pages/phar/wp-cli.phar \
        -o "$wp_tmp/wp-cli.phar" \
      && curl -fsSL --proto '=https' --tlsv1.2 \
        https://raw.githubusercontent.com/wp-cli/builds/gh-pages/phar/wp-cli.phar.sha256 \
        -o "$wp_tmp/wp-cli.phar.sha256"; then
      expected="$(awk 'NR==1 {print $1}' "$wp_tmp/wp-cli.phar.sha256")"
      actual="$(sha256sum "$wp_tmp/wp-cli.phar" | awk '{print $1}')"
      if [[ -n "$expected" && "$expected" == "$actual" ]] && php "$wp_tmp/wp-cli.phar" --info >/dev/null 2>&1; then
        install -m 0755 "$wp_tmp/wp-cli.phar" /usr/local/bin/wp
        echo "[BPanel] WP-CLI installed at /usr/local/bin/wp."
      else
        echo "[BPanel] WARNING: WP-CLI download failed checksum/verification; skipping." >&2
      fi
    else
      echo "[BPanel] WARNING: could not download WP-CLI; skipping." >&2
    fi
    rm -rf "$wp_tmp"
  fi
fi

# Optional inbound mail antivirus. Rejecting at the Milter boundary means a
# malicious attachment never reaches Dovecot or a customer's IMAP client.
MAIL_AV="${BPANEL_MAIL_AV:-}"
if [[ -z "$MAIL_AV" ]]; then
  if [[ -r /dev/tty ]]; then
    read -r -p "[BPanel] Install ClamAV inbound mail scanning (needs ~700 MB RAM)? [y/N] " av_answer < /dev/tty || av_answer=""
    case "${av_answer,,}" in
      y|yes) MAIL_AV=1 ;;
      *) MAIL_AV=0 ;;
    esac
  else
    MAIL_AV=0
  fi
fi
if [[ "$MAIL_AV" == "1" ]]; then
  echo "[BPanel] Installing ClamAV mail scanning…"
  if DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends clamav clamav-daemon clamav-milter; then
    systemctl enable --now clamav-freshclam >/dev/null 2>&1 || true
    for _ in $(seq 1 36); do
      compgen -G '/var/lib/clamav/daily.*' >/dev/null && break
      sleep 5
    done
    install -d -o clamav -g clamav -m 0755 /var/spool/postfix/clamav
    if [[ -f /etc/clamav/clamav-milter.conf ]]; then
      sed -i \
        -e 's#^MilterSocket .*#MilterSocket /var/spool/postfix/clamav/clamav-milter.sock#' \
        -e 's#^MilterSocketGroup .*#MilterSocketGroup postfix#' \
        -e 's#^MilterSocketMode .*#MilterSocketMode 660#' \
        -e 's#^OnInfected .*#OnInfected Reject#' \
        /etc/clamav/clamav-milter.conf
    fi
    systemctl enable --now clamav-daemon clamav-milter >/dev/null 2>&1 || true
    if systemctl is-active --quiet clamav-daemon && systemctl is-active --quiet clamav-milter; then
      postconf -e 'smtpd_milters = unix:clamav/clamav-milter.sock'
      postconf -e 'milter_default_action = tempfail'
      postconf -e 'milter_protocol = 6'
      postfix check
      systemctl reload postfix
      echo "[BPanel] ClamAV mail scanning enabled."
    else
      echo "[BPanel] WARNING: ClamAV did not start; mail scanning is not enabled." >&2
    fi
  else
    echo "[BPanel] WARNING: ClamAV installation failed; mail scanning is not enabled." >&2
  fi
fi

# Node.js 22+.
NODE_MAJOR=0
if command -v node >/dev/null 2>&1; then NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0); fi
if [[ ! -x /usr/bin/node ]] || [[ "$NODE_MAJOR" -lt 22 ]]; then
  echo "[BPanel] Installing Node.js 22…"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
corepack enable >/dev/null 2>&1 || true
corepack prepare pnpm@12.15.0 --activate >/dev/null 2>&1 || npm install -g pnpm@12.15.0

if ! command -v cargo >/dev/null 2>&1 || [[ "$(printf '%s\n' 1.85 "$(cargo --version 2>/dev/null | awk '{print $2}' | cut -d. -f1-2)" | sort -V | head -1)" != "1.85" ]]; then
  echo "[BPanel] Installing a current Rust toolchain (edition 2024)…"
  export RUSTUP_HOME=/usr/local/rustup
  export CARGO_HOME=/usr/local/cargo
  export PATH="/usr/local/cargo/bin:$PATH"
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable --no-modify-path
  export PATH="/usr/local/cargo/bin:$PATH"
fi

getent group bpanel >/dev/null || groupadd --system bpanel
id bpanel >/dev/null 2>&1 || useradd --system --gid bpanel --home-dir "$DATA_DIR" --shell /usr/sbin/nologin bpanel
chown -R bpanel:bpanel /usr/local/cargo /usr/local/rustup 2>/dev/null || true
install -d -o bpanel -g bpanel -m 0750 "$DATA_DIR"
install -d -o root -g bpanel -m 0750 /etc/bpanel

echo "[BPanel] Fetching source…"
if [[ -n "${BPANEL_SOURCE_DIR:-}" ]]; then
  [[ -d "$BPANEL_SOURCE_DIR" ]] || { echo "BPANEL_SOURCE_DIR is not a directory." >&2; exit 1; }
  install -d -o bpanel -g bpanel -m 0750 "$APP_DIR"
  rsync -a --delete \
    --exclude node_modules --exclude target --exclude .git --exclude '.env' \
    "$BPANEL_SOURCE_DIR"/ "$APP_DIR"/
elif [[ -d "$APP_DIR/.git" ]]; then
  git -C "$APP_DIR" fetch --depth 1 origin "$REF"
  git -C "$APP_DIR" checkout -q FETCH_HEAD
else
  install -d -o bpanel -g bpanel -m 0750 "$APP_DIR"
  git clone --depth 1 --branch "$REF" "$REPO_URL" "$APP_DIR"
fi
chown -R bpanel:bpanel "$APP_DIR"

systemctl enable --now postgresql redis-server >/dev/null 2>&1
systemctl enable --now bind9 postfix dovecot mariadb >/dev/null 2>&1 || true

if [[ ! -f "$ENV_FILE" ]]; then
  DB_PASS="$(openssl rand -hex 24)"
  DB_URL="postgres://bpanel:${DB_PASS}@127.0.0.1:5432/bpanel"
  ENCRYPTION_KEY="$(openssl rand -base64 32)"
  SESSION_SECRET="$(openssl rand -hex 32)"
  ADMIN_PASSWORD="${BPANEL_ADMIN_PASSWORD:-$(openssl rand -hex 16)}"
  if runuser -u postgres -- psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='bpanel'" | grep -q 1; then
    runuser -u postgres -- psql -v ON_ERROR_STOP=1 -c "ALTER ROLE bpanel WITH LOGIN PASSWORD '$DB_PASS'" >/dev/null
  else
    runuser -u postgres -- psql -v ON_ERROR_STOP=1 -c "CREATE ROLE bpanel LOGIN PASSWORD '$DB_PASS'" >/dev/null
  fi
  runuser -u postgres -- psql -tAc "SELECT 1 FROM pg_database WHERE datname='bpanel'" | grep -q 1 || runuser -u postgres -- createdb -O bpanel bpanel
else
  echo "[BPanel] Keeping existing $ENV_FILE secrets."
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
  DB_URL="${DATABASE_URL:-}"
  [[ -n "$DB_URL" ]] || { echo "Existing $ENV_FILE has no DATABASE_URL." >&2; exit 1; }
  ENCRYPTION_KEY="${ENCRYPTION_KEY:-}"
  SESSION_SECRET="${SESSION_SECRET:-}"
  ADMIN_PASSWORD="${BOOTSTRAP_ADMIN_PASSWORD:-}"
  ADMIN_EMAIL="${BOOTSTRAP_ADMIN_EMAIL:-$ADMIN_EMAIL}"
  [[ -n "$ENCRYPTION_KEY" && -n "$SESSION_SECRET" && -n "$ADMIN_PASSWORD" ]] || {
    echo "Existing $ENV_FILE is missing required secrets; back it up and remove it to reinstall." >&2
    exit 1
  }
  DB_PASS=""
fi

PUBLIC_URL="https://$DOMAIN"
COOKIE_SECURE="true"
if [[ "$ALLOW_HTTP" == "1" && -z "$DOMAIN" ]]; then
  PUBLIC_URL="http://127.0.0.1:8080"
  COOKIE_SECURE="false"
fi
cat > "$ENV_FILE" <<EOF
NODE_ENV=production
PORT=7000
HOST=127.0.0.1
PUBLIC_URL=$PUBLIC_URL
PANEL_NAME=$PANEL_NAME
DATABASE_URL=$DB_URL
REDIS_URL=redis://127.0.0.1:6379
ENCRYPTION_KEY=$ENCRYPTION_KEY
SESSION_SECRET=$SESSION_SECRET
BOOTSTRAP_ADMIN_EMAIL=$ADMIN_EMAIL
BOOTSTRAP_ADMIN_USERNAME=admin
BOOTSTRAP_ADMIN_PASSWORD=$ADMIN_PASSWORD
COOKIE_SECURE=$COOKIE_SECURE
AGENT_TIMEOUT_MS=30000
NODE_POLL_INTERVAL_MS=30000
EOF
chmod 600 "$ENV_FILE"
chown root:root "$ENV_FILE"

echo "[BPanel] Building control plane and agent…"
runuser -u bpanel -- env HOME="$DATA_DIR" PATH="$PATH" bash -lc "cd '$APP_DIR' && pnpm install --frozen-lockfile && pnpm build"
runuser -u bpanel -- env HOME="$DATA_DIR" PATH="$PATH" bash -lc "cd '$APP_DIR' && cargo build --release -p bpanel-agent"

install -m 0755 "$APP_DIR/target/release/bpanel-agent" /usr/local/bin/bpanel-agent
install -m 0644 "$APP_DIR/infra/bpanel-agent.service" /etc/systemd/system/bpanel-agent.service
install -m 0644 "$APP_DIR/infra/bpanel-api.service" /etc/systemd/system/bpanel-api.service

# The first migration needs the environment; the API also applies migrations on boot.
runuser -u bpanel -- env HOME="$DATA_DIR" PATH="$PATH" bash -lc "cd '$APP_DIR' && node apps/api/dist/scripts/migrate.js"

# Create the local node and capture its one-time secret without echoing it.
NODE_JSON="$(runuser -u bpanel -- env HOME="$DATA_DIR" PATH="$PATH" \
  BPANEL_NODE_NAME="node-local" BPANEL_NODE_HOSTNAME="$(hostname -f 2>/dev/null || hostname)" \
  BPANEL_NODE_ADDRESS="127.0.0.1" BPANEL_NODE_PORT="8443" \
  BPANEL_NODE_ROLES="web,mail,dns,db,backup" \
  bash -lc "cd '$APP_DIR' && node apps/api/dist/scripts/create-node.js")"
NODE_ID="$(jq -r '.id' <<<"$NODE_JSON")"
NODE_SECRET="$(jq -r '.secret // empty' <<<"$NODE_JSON")"
if [[ -z "$NODE_SECRET" && ! -f "$AGENT_FILE" ]]; then
  NODE_JSON="$(runuser -u bpanel -- env HOME="$DATA_DIR" PATH="$PATH" BPANEL_NODE_ROTATE_SECRET=1 \
    BPANEL_NODE_NAME="node-local" BPANEL_NODE_HOSTNAME="$(hostname -f 2>/dev/null || hostname)" \
    BPANEL_NODE_ADDRESS="127.0.0.1" BPANEL_NODE_PORT="8443" BPANEL_NODE_ROLES="web,mail,dns,db,backup" \
    bash -lc "cd '$APP_DIR' && node apps/api/dist/scripts/create-node.js")"
  NODE_SECRET="$(jq -r '.secret' <<<"$NODE_JSON")"
fi
if [[ ! -f "$AGENT_FILE" ]]; then
  [[ -n "$NODE_SECRET" ]] || { echo "Could not obtain the node secret." >&2; exit 1; }
  cat > "$AGENT_FILE" <<EOF
node_id = "$NODE_ID"
secret = "$NODE_SECRET"
bind = "127.0.0.1:8443"

state_dir = "$DATA_DIR"
home_root = "/home"
backup_dir = "/var/backups/bpanel"
vmail_root = "/var/vmail"
php_fpm_dir = "/etc/php"
panel_url = "$([[ -n "$DOMAIN" ]] && echo "https://$DOMAIN" || echo "http://127.0.0.1:8080")"
EOF
  chmod 600 "$AGENT_FILE"
else
  chmod 600 "$AGENT_FILE"
fi
install -d -o root -g root -m 0700 /var/backups/bpanel

PUBLIC_URL="https://$DOMAIN"
COOKIE_SECURE="true"
if [[ "$ALLOW_HTTP" == "1" && -z "$DOMAIN" ]]; then
  PUBLIC_URL="http://127.0.0.1:8080"
  COOKIE_SECURE="false"
fi

cat > "$ENV_FILE" <<EOF
NODE_ENV=production
PORT=7000
HOST=127.0.0.1
PUBLIC_URL=$PUBLIC_URL
PANEL_NAME=$PANEL_NAME
DATABASE_URL=$DB_URL
REDIS_URL=redis://127.0.0.1:6379
ENCRYPTION_KEY=$ENCRYPTION_KEY
SESSION_SECRET=$SESSION_SECRET
BOOTSTRAP_ADMIN_EMAIL=$ADMIN_EMAIL
BOOTSTRAP_ADMIN_USERNAME=admin
BOOTSTRAP_ADMIN_PASSWORD=$ADMIN_PASSWORD
COOKIE_SECURE=$COOKIE_SECURE
AGENT_TIMEOUT_MS=30000
NODE_POLL_INTERVAL_MS=30000
EOF
chmod 600 "$ENV_FILE"
chown root:root "$ENV_FILE"

# Nginx reverse proxy.
if [[ "$ALLOW_HTTP" == "1" && -z "$DOMAIN" ]]; then
  LISTEN="127.0.0.1:8080"
  LISTEN6="[::1]:8080"
  SERVER_NAME="_"
else
  LISTEN="80"
  LISTEN6="[::]:80"
  SERVER_NAME="$DOMAIN"
fi
cat > /etc/nginx/sites-available/bpanel <<EOF
server {
    listen $LISTEN;
    listen $LISTEN6;
    server_name $SERVER_NAME;
    server_tokens off;
    client_max_body_size 512m;

    # Do not let the SPA fallback answer scans for secrets or archives.
    location ~ /\.(?!well-known) { deny all; }
    location ~* ^/(?:database|dump|backup)\.(?:sql|zip|tar|gz)$ { deny all; }

    location / {
        proxy_pass http://127.0.0.1:7000;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 600s;
        proxy_send_timeout 600s;
        proxy_buffering off;
    }
}
EOF
rm -f /etc/nginx/sites-enabled/default
ln -sf /etc/nginx/sites-available/bpanel /etc/nginx/sites-enabled/bpanel
nginx -t
systemctl enable --now nginx
systemctl reload nginx

if [[ -n "$DOMAIN" ]]; then
  echo "[BPanel] Requesting a TLS certificate for $DOMAIN…"
  if certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --redirect -m "$ADMIN_EMAIL"; then
    PUBLIC_URL="https://$DOMAIN"
    COOKIE_SECURE="true"
  else
    echo "[BPanel] WARNING: certificate issuance failed. The panel remains on HTTP." >&2
    echo "Fix DNS for $DOMAIN, then run: certbot --nginx -d $DOMAIN --redirect" >&2
    PUBLIC_URL="http://$DOMAIN"
    COOKIE_SECURE="false"
    sed -i "s#^PUBLIC_URL=.*#PUBLIC_URL=$PUBLIC_URL#; s#^COOKIE_SECURE=.*#COOKIE_SECURE=$COOKIE_SECURE#" "$ENV_FILE"
  fi
fi

systemctl daemon-reload
systemctl enable --now bpanel-agent
systemctl enable --now bpanel-api

if command -v fail2ban-client >/dev/null 2>&1 && [[ ! -e /etc/fail2ban/jail.local ]]; then
  cat > /etc/fail2ban/jail.local <<'EOF'
[sshd]
enabled = true
maxretry = 5
findtime = 10m
bantime = 1h
EOF
  systemctl enable --now fail2ban
fi

echo "[BPanel] Waiting for the API health check…"
for _ in $(seq 1 40); do
  if curl -fsS -m 2 http://127.0.0.1:7000/healthz >/dev/null 2>&1; then break; fi
  sleep 1
done
if ! curl -fsS -m 3 http://127.0.0.1:7000/healthz >/dev/null 2>&1; then
  echo "BPanel API did not become healthy. Inspect:" >&2
  echo "  journalctl -u bpanel-api -n 100 --no-pager" >&2
  exit 1
fi

install -m 0755 "$APP_DIR/deploy/bpanel-backup.sh" /usr/local/sbin/bpanel-backup
echo "15 3 * * * root /usr/local/sbin/bpanel-backup >/dev/null 2>&1" > /etc/cron.d/bpanel-backup
chmod 0644 /etc/cron.d/bpanel-backup

cat > /root/.bpanel-credentials <<EOF
BPanel URL: $PUBLIC_URL
Admin email: $ADMIN_EMAIL
Admin password: $ADMIN_PASSWORD
Local API: http://127.0.0.1:7000
Node: $NODE_ID
Config: $ENV_FILE
EOF
chmod 600 /root/.bpanel-credentials

echo
echo "BPanel is installed."
echo "  URL:      $PUBLIC_URL"
echo "  Admin:    $ADMIN_EMAIL"
echo "  Password: stored in /root/.bpanel-credentials (mode 0600)"
echo "  Health:   $(curl -fsS -m 3 http://127.0.0.1:7000/healthz)"
echo
echo "Production checklist: point DNS at this host, keep 8443 on a private network,"
echo "enable a firewall, and change the bootstrap password after first login."
