#!/usr/bin/env bash
# BPanel installer for Debian/Ubuntu.
#
#   curl -fsSL https://raw.githubusercontent.com/andrewlewa/bandrewpanel/refs/heads/main/install.sh \
#     | sudo env BPANEL_DOMAIN=panel.example.com BPANEL_ADMIN_EMAIL=you@example.com bash
#
# Modes (flag or BPANEL_MODE):
#   --panel   Control plane only: Node.js, PostgreSQL, Redis, nginx, certbot.
#   --agent   Node agent only: nginx edge, PHP, mail, DNS, FTP, quota, agent.
#   --both    Panel plus agent on this host (default).
#   --help    Print usage.
#
# Panel environment:
#   BPANEL_DOMAIN          Public panel hostname (A/AAAA record must point here)
#   BPANEL_ADMIN_EMAIL     ACME + bootstrap admin address
#   BPANEL_ADMIN_PASSWORD  Optional; generated and stored in /root/.bpanel-credentials
#   BPANEL_DIR             Install directory (default /opt/bpanel)
#   BPANEL_REF             Git branch/tag (default main)
#   BPANEL_SOURCE_DIR      Copy this local checkout instead of cloning (private installs)
#   BPANEL_PANEL_NAME      Product name shown in the panel
#   BPANEL_ALLOW_HTTP=1    Local-only HTTP mode for testing (binds 127.0.0.1:8080)
#
# Agent environment:
#   BPANEL_NODE_ID         Node id from the panel (required in agent mode)
#   BPANEL_NODE_SECRET     Node secret from the panel; generated and printed when empty
#   BPANEL_AGENT_BIND      Agent listen address (default 127.0.0.1:8443)
#   BPANEL_PANEL_URL       Optional control-plane URL, stored as panel_url
#   BPANEL_DOMAIN          Optional; stored as panel_domain on the node
#
# Agent hosts (and both mode):
#   BPANEL_INSTALL_WP_CLI  Set to 1 to install WP-CLI without prompting
#   BPANEL_MAIL_AV=1       Install ClamAV mail scanning without prompting
#   BPANEL_PHP_VERSIONS    Comma-separated PHP versions, for example 8.3,8.4
#   BPANEL_PHP_REPO        Set to ondrej to make PHP 7.4-8.5 installable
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
MODE="${BPANEL_MODE:-}"

AGENT_BIND="${BPANEL_AGENT_BIND:-127.0.0.1:8443}"
AGENT_SECRET_GENERATED=0
NODE_ID=""

log() { echo "[BPanel] $*"; }
warn() { echo "[BPanel] WARNING: $*" >&2; }
die() { echo "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
BPanel installer — install the control plane, a node agent, or both.

Usage:
  install.sh [--panel|--agent|--both]
  install.sh --help

Modes:
  --panel   Control plane only. Installs Node.js/pnpm, PostgreSQL, Redis,
            nginx and certbot, then builds apps/api and apps/web, migrates the
            database and starts bpanel-api. No PHP, mail, DNS, FTP or agent.
  --agent   Node agent only. Installs the nginx edge, PHP-FPM, mail, DNS, FTP,
            quota and the Rust agent, then starts bpanel-agent. No PostgreSQL,
            Redis or control-plane build.
  --both    Panel and agent on this host, with the local node registered at
            127.0.0.1. This is the default when no mode is selected.

The mode can also be set with BPANEL_MODE=panel|agent|both. Without a flag, a
terminal shows a menu; a non-interactive run (curl | bash) installs both.

Panel environment:
  BPANEL_DOMAIN          Public panel hostname (required unless BPANEL_ALLOW_HTTP=1)
  BPANEL_ADMIN_EMAIL     ACME + bootstrap admin address
  BPANEL_ADMIN_PASSWORD  Optional; otherwise generated and stored in /root/.bpanel-credentials
  BPANEL_DIR             Install directory (default /opt/bpanel)
  BPANEL_REF             Git branch/tag (default main)
  BPANEL_SOURCE_DIR      Copy this local checkout instead of cloning (private installs)
  BPANEL_ALLOW_HTTP=1    Local-only HTTP mode for testing (binds 127.0.0.1:8080)

Agent environment:
  BPANEL_NODE_ID         Node id from the panel (required)
  BPANEL_NODE_SECRET     Node secret from the panel; generated and printed once when empty
  BPANEL_AGENT_BIND      Agent listen address (default 127.0.0.1:8443)
  BPANEL_PANEL_URL       Optional control-plane URL, stored as panel_url
  BPANEL_DOMAIN          Optional; stored as panel_domain on the node

Hosting options (agent and both modes):
  BPANEL_INSTALL_WP_CLI=1  Install WP-CLI without prompting
  BPANEL_MAIL_AV=1         Install ClamAV inbound mail scanning without prompting
  BPANEL_PHP_VERSIONS      Comma-separated PHP versions, for example 8.3,8.4
  BPANEL_PHP_REPO=ondrej   Add the ondrej/php PPA so 7.4-8.5 are installable
EOF
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --panel|--agent|--both) MODE="${1#--}" ;;
      --help|-h) usage; exit 0 ;;
      *) usage >&2; die "Unknown argument: $1" ;;
    esac
    shift
  done
  if [[ -n "$MODE" ]]; then
    case "$MODE" in
      panel|agent|both) ;;
      *) die "BPANEL_MODE must be panel, agent or both (got: $MODE)." ;;
    esac
  fi
}

# Interactive hosts get a menu; non-interactive runs keep the historical
# default so existing one-liners still install a full single-server setup.
select_mode() {
  [[ -n "$MODE" ]] && return 0
  if [[ -t 0 ]]; then
    log "Select what to install on this host:"
    cat <<'EOF'
  1) panel  Control plane only
  2) agent  Node agent only
  3) both   Panel and agent on this host
EOF
    read -r -p "[BPanel] Mode [3]: " mode_answer < /dev/tty || mode_answer=""
    case "${mode_answer:-3}" in
      1|panel) MODE=panel ;;
      2|agent) MODE=agent ;;
      3|both) MODE=both ;;
      *) die "Invalid mode selection: $mode_answer" ;;
    esac
  else
    MODE=both
  fi
}

panel_enabled() { [[ "$MODE" == "panel" || "$MODE" == "both" ]]; }
agent_enabled() { [[ "$MODE" == "agent" || "$MODE" == "both" ]]; }

preflight() {
  if [[ $EUID -ne 0 ]]; then
    die "BPanel installer must run as root."
  fi

  if panel_enabled && [[ -z "$DOMAIN" && "$ALLOW_HTTP" != "1" ]]; then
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
    die "BPANEL_DOMAIN is not a valid hostname."
  fi

  if ! command -v apt-get >/dev/null 2>&1; then
    die "This installer supports Debian/Ubuntu (apt-get) hosts."
  fi
  # shellcheck source=/dev/null
  . /etc/os-release
  case "${ID:-}" in
    ubuntu|debian) ;;
    *) die "Unsupported distribution: ${ID:-unknown}. Use Debian 12+ or Ubuntu 24.04+." ;;
  esac
}

install_base_packages() {
  export DEBIAN_FRONTEND=noninteractive
  export DOTENV_CONFIG_QUIET=true
  log "Installing system packages…"
  apt-get update -y
  local packages=(
    curl ca-certificates git build-essential pkg-config libssl-dev jq openssl
    nginx certbot python3-certbot-nginx
    rclone zip unzip rsync ufw fail2ban
  )
  if panel_enabled; then
    packages+=(postgresql redis-server)
  fi
  if agent_enabled; then
    packages+=(nftables quota)
  fi
  apt-get install -y --no-install-recommends "${packages[@]}"
}

# Optional third-party PHP repository. The distro only ships one PHP version,
# so BPANEL_PHP_REPO=ondrej is what makes 7.4 through 8.5 installable.
ensure_php_repo() {
  case "${BPANEL_PHP_REPO:-}" in
    ""|none|distro) return 0 ;;
    ondrej)
      log "Adding the ondrej/php repository for all PHP versions…"
      apt-get install -y --no-install-recommends software-properties-common ca-certificates gnupg >/dev/null
      add-apt-repository -y ppa:ondrej/php >/dev/null
      apt-get update -qq
      ;;
    *) die "BPANEL_PHP_REPO must be one of: none, ondrej." ;;
  esac
}

# Choose the PHP versions to install. The panel detects the versions that are
# actually present on each node and only offers those in the UI; this prompt
# controls which versions the installer puts on the node.
install_php() {
  ensure_php_repo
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
      die "[BPanel] No PHP-FPM package candidates were found. Add a PHP repository or set BPANEL_PHP_VERSIONS explicitly."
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
    die "[BPanel] No PHP versions selected."
  fi
  php_packages=()
  selected_php=()
  for php_version in "${PHP_VERSION_LIST[@]}"; do
    if [[ ! "$php_version" =~ ^[0-9]+\.[0-9]+$ ]]; then
      die "[BPanel] Invalid PHP version: $php_version (expected major.minor)."
    fi
    php_policy="$(apt-cache policy "php${php_version}-fpm" 2>/dev/null || true)"
    php_candidate="$(printf '%s\n' "$php_policy" | awk '/Candidate:/{if (!seen) { print $2; seen = 1 }}')"
    if [[ -z "$php_candidate" || "$php_candidate" == "(none)" ]]; then
      warn "PHP ${php_version} is not installable from the configured package repositories; skipping."
      continue
    fi
    selected_php+=("$php_version")
    for extension in fpm cli mysql curl mbstring xml zip gd intl; do
      php_packages+=("php${php_version}-${extension}")
    done
  done
  if [[ ${#selected_php[@]} -eq 0 ]]; then
    mapfile -t php_candidates < <(
      apt-cache pkgnames 2>/dev/null \
        | sed -n 's/^php\([0-9][0-9]*\.[0-9][0-9]*\)-fpm$/\1/p' \
        | sort -V -r | awk '!seen[$0]++'
    )
    die "[BPanel] None of the requested PHP versions are available. Choose one of: ${php_candidates[*]:-none}."
  fi
  PHP_VERSION_LIST=("${selected_php[@]}")
  log "PHP packages: ${PHP_VERSION_LIST[*]}"

  apt-get install -y --no-install-recommends "${php_packages[@]}"
}

# Hosting services. Meta packages keep this portable across Ubuntu releases.
install_hosting_packages() {
  apt-get install -y --no-install-recommends \
    bind9 bind9utils postfix dovecot-core dovecot-imapd dovecot-pop3d dovecot-lmtpd dovecot-sieve dovecot-managesieved \
    vsftpd mariadb-server
}

install_wp_cli() {
  # Optional WP-CLI. The one-line/curl path has no interactive stdin, so this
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
      log "WP-CLI is already installed."
    else
      log "Installing WP-CLI…"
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
          log "WP-CLI installed at /usr/local/bin/wp."
        else
          warn "WP-CLI download failed checksum/verification; skipping."
        fi
      else
        warn "could not download WP-CLI; skipping."
      fi
      rm -rf "$wp_tmp"
    fi
  fi
}

# Optional inbound mail antivirus. Rejecting at the Milter boundary means a
# malicious attachment never reaches Dovecot or a customer's IMAP client.
install_mail_av() {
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
    log "Installing ClamAV mail scanning…"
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
        log "ClamAV mail scanning enabled."
      else
        warn "ClamAV did not start; mail scanning is not enabled."
      fi
    else
      warn "ClamAV installation failed; mail scanning is not enabled."
    fi
  fi
}

# Node.js 22+.
install_nodejs() {
  NODE_MAJOR=0
  if command -v node >/dev/null 2>&1; then NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0); fi
  if [[ ! -x /usr/bin/node ]] || [[ "$NODE_MAJOR" -lt 22 ]]; then
    log "Installing Node.js 22…"
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
    apt-get install -y nodejs
  fi
  export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
  corepack enable >/dev/null 2>&1 || true
  corepack prepare pnpm@12.15.0 --activate >/dev/null 2>&1 || npm install -g pnpm@12.15.0
}

install_rust() {
  if ! command -v cargo >/dev/null 2>&1 || [[ "$(printf '%s\n' 1.85 "$(cargo --version 2>/dev/null | awk '{print $2}' | cut -d. -f1-2)" | sort -V | head -1)" != "1.85" ]]; then
    log "Installing a current Rust toolchain (edition 2024)…"
    export RUSTUP_HOME=/usr/local/rustup
    export CARGO_HOME=/usr/local/cargo
    export PATH="/usr/local/cargo/bin:$PATH"
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable --no-modify-path
    export PATH="/usr/local/cargo/bin:$PATH"
  fi
}

ensure_user_and_dirs() {
  getent group bpanel >/dev/null || groupadd --system bpanel
  id bpanel >/dev/null 2>&1 || useradd --system --gid bpanel --home-dir "$DATA_DIR" --shell /usr/sbin/nologin bpanel
  chown -R bpanel:bpanel /usr/local/cargo /usr/local/rustup 2>/dev/null || true
  install -d -o bpanel -g bpanel -m 0750 "$DATA_DIR"
  install -d -o root -g bpanel -m 0750 /etc/bpanel
  install -d -o root -g root -m 0700 /var/backups/bpanel
}

fetch_source() {
  log "Fetching source…"
  if [[ -z "${BPANEL_SOURCE_DIR:-}" ]]; then
    local self_dir
    self_dir="$(cd "$(dirname "${BASH_SOURCE[0]:-}")" 2>/dev/null && pwd || true)"
    if [[ -n "$self_dir" && -f "$self_dir/Cargo.toml" && -d "$self_dir/apps/api" ]]; then
      BPANEL_SOURCE_DIR="$self_dir"
      log "Using the local checkout at $self_dir"
    fi
  fi
  if [[ -n "${BPANEL_SOURCE_DIR:-}" && "${BPANEL_SOURCE_DIR}" == "$APP_DIR" ]]; then
    chown -R bpanel:bpanel "$APP_DIR"
    return 0
  fi
  if [[ -n "${BPANEL_SOURCE_DIR:-}" ]]; then
    [[ -d "$BPANEL_SOURCE_DIR" ]] || die "BPANEL_SOURCE_DIR is not a directory."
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
}

enable_hosting_services() {
  if panel_enabled; then
    systemctl enable --now postgresql redis-server >/dev/null 2>&1
  fi
  if agent_enabled; then
    systemctl enable --now bind9 postfix dovecot mariadb >/dev/null 2>&1 || true
  fi
}

# The agent owns customer vhosts; the edge just needs to be up and must not
# answer unknown hosts with the distribution default site.
enable_agent_edge() {
  rm -f /etc/nginx/sites-enabled/default
  nginx -t
  systemctl enable --now nginx
}

# Create the PostgreSQL role/database once and generate every panel secret.
# Re-runs keep the existing secrets in $ENV_FILE.
setup_panel_secrets() {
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
    log "Keeping existing $ENV_FILE secrets."
    set -a
    # shellcheck disable=SC1090
    . "$ENV_FILE"
    set +a
    DB_URL="${DATABASE_URL:-}"
    [[ -n "$DB_URL" ]] || die "Existing $ENV_FILE has no DATABASE_URL."
    ENCRYPTION_KEY="${ENCRYPTION_KEY:-}"
    SESSION_SECRET="${SESSION_SECRET:-}"
    ADMIN_PASSWORD="${BOOTSTRAP_ADMIN_PASSWORD:-}"
    ADMIN_EMAIL="${BOOTSTRAP_ADMIN_EMAIL:-$ADMIN_EMAIL}"
    [[ -n "$ENCRYPTION_KEY" && -n "$SESSION_SECRET" && -n "$ADMIN_PASSWORD" ]] || {
      die "Existing $ENV_FILE is missing required secrets; back it up and remove it to reinstall."
    }
    DB_PASS=""
  fi
}

write_api_env() {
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
}

build_sources() {
  if panel_enabled && agent_enabled; then
    log "Building control plane and agent…"
  elif panel_enabled; then
    log "Building control plane…"
  else
    log "Building node agent…"
  fi
  if panel_enabled; then
    runuser -u bpanel -- env HOME="$DATA_DIR" PATH="$PATH" bash -lc "cd '$APP_DIR' && pnpm install --frozen-lockfile && pnpm build"
  fi
  if agent_enabled; then
    runuser -u bpanel -- env HOME="$DATA_DIR" PATH="$PATH" bash -lc "cd '$APP_DIR' && cargo build --release -p bpanel-agent"
  fi
}

install_api_unit() {
  install -m 0644 "$APP_DIR/infra/bpanel-api.service" /etc/systemd/system/bpanel-api.service
}

install_agent_binary() {
  install -m 0755 "$APP_DIR/target/release/bpanel-agent" /usr/local/bin/bpanel-agent
  install -m 0644 "$APP_DIR/infra/bpanel-agent.service" /etc/systemd/system/bpanel-agent.service
}

# The first migration needs the environment; the API also applies migrations on boot.
run_migrations() {
  # shellcheck disable=SC1090
  ( set -a; . "$ENV_FILE"; set +a; cd "$APP_DIR" && node apps/api/dist/scripts/migrate.js )
}

# both mode: register the local node and capture its one-time secret without
# echoing it.
install_local_node() {
  # shellcheck disable=SC1090
  NODE_JSON="$( set -a; . "$ENV_FILE"; set +a
    cd "$APP_DIR"
    BPANEL_NODE_NAME="node-local" BPANEL_NODE_HOSTNAME="$(hostname -f 2>/dev/null || hostname)" \
    BPANEL_NODE_ADDRESS="127.0.0.1" BPANEL_NODE_PORT="8443" \
    BPANEL_NODE_ROLES="web,mail,dns,db,backup" \
    node apps/api/dist/scripts/create-node.js )"
  NODE_ID="$(jq -r '.id' <<<"$NODE_JSON")"
  NODE_SECRET="$(jq -r '.secret // empty' <<<"$NODE_JSON")"
  if [[ -z "$NODE_SECRET" && ! -f "$AGENT_FILE" ]]; then
    # shellcheck disable=SC1090
    NODE_JSON="$( set -a; . "$ENV_FILE"; set +a
      cd "$APP_DIR"
      BPANEL_NODE_ROTATE_SECRET=1 \
      BPANEL_NODE_NAME="node-local" BPANEL_NODE_HOSTNAME="$(hostname -f 2>/dev/null || hostname)" \
      BPANEL_NODE_ADDRESS="127.0.0.1" BPANEL_NODE_PORT="8443" BPANEL_NODE_ROLES="web,mail,dns,db,backup" \
      node apps/api/dist/scripts/create-node.js )"
    NODE_SECRET="$(jq -r '.secret' <<<"$NODE_JSON")"
  fi
  if [[ ! -f "$AGENT_FILE" ]]; then
    [[ -n "$NODE_SECRET" ]] || die "Could not obtain the node secret."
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
}

# agent mode: the node is installed before the panel can reach it, so identity
# comes from the environment (or a generated secret that is printed once).
configure_agent_identity() {
  local node_id="${BPANEL_NODE_ID:-}"
  local node_secret="${BPANEL_NODE_SECRET:-}"
  local panel_url="${BPANEL_PANEL_URL:-}"
  local existing_secret="" reused=0

  [[ -n "$node_id" ]] || die "BPANEL_NODE_ID is required in agent mode. Copy the node id from the panel."
  [[ "$node_id" =~ ^[A-Za-z0-9-]+$ ]] || die "BPANEL_NODE_ID may only contain letters, numbers and hyphens."
  local bind_port="${AGENT_BIND##*:}"
  if [[ ! "$AGENT_BIND" =~ ^[^\"[:space:]]+:[0-9]{1,5}$ ]] \
    || (( 10#$bind_port < 1 || 10#$bind_port > 65535 )); then
    die "BPANEL_AGENT_BIND must be host:port, for example 127.0.0.1:8443."
  fi
  if [[ -n "$panel_url" && ! "$panel_url" =~ ^https?://[^\"[:space:]]+$ ]]; then
    die "BPANEL_PANEL_URL must start with http:// or https:// and contain no spaces."
  fi

  if [[ -f "$AGENT_FILE" ]]; then
    existing_secret="$(sed -n 's/^secret[[:space:]]*=[[:space:]]*"\(.*\)"[[:space:]]*$/\1/p' "$AGENT_FILE" | head -n 1)"
  fi
  if [[ -z "$node_secret" ]]; then
    if [[ -n "$existing_secret" ]]; then
      node_secret="$existing_secret"
      reused=1
    else
      node_secret="$(openssl rand -hex 32)"
      AGENT_SECRET_GENERATED=1
    fi
  fi
  (( ${#node_secret} >= 24 )) || die "BPANEL_NODE_SECRET must be at least 24 characters (the agent rejects shorter secrets)."

  cat > "$AGENT_FILE" <<EOF
node_id = "$node_id"
secret = "$node_secret"
bind = "$AGENT_BIND"

state_dir = "$DATA_DIR"
home_root = "/home"
backup_dir = "/var/backups/bpanel"
vmail_root = "/var/vmail"
php_fpm_dir = "/etc/php"
EOF
  if [[ -n "$panel_url" ]]; then
    printf 'panel_url = "%s"\n' "$panel_url" >> "$AGENT_FILE"
  fi
  if [[ -n "$DOMAIN" ]]; then
    printf 'panel_domain = "%s"\n' "$DOMAIN" >> "$AGENT_FILE"
  fi
  chmod 600 "$AGENT_FILE"
  chown root:root "$AGENT_FILE"
  NODE_ID="$node_id"
  AGENT_SECRET="$node_secret"
  AGENT_SECRET_REUSED="$reused"
}

configure_panel_nginx() {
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
}

request_panel_certificate() {
  [[ -n "$DOMAIN" ]] || return 0
  log "Requesting a TLS certificate for $DOMAIN…"
  if certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --redirect -m "$ADMIN_EMAIL"; then
    PUBLIC_URL="https://$DOMAIN"
    COOKIE_SECURE="true"
  else
    warn "certificate issuance failed. The panel remains on HTTP."
    echo "[BPanel] Fix DNS for $DOMAIN, then run: certbot --nginx -d $DOMAIN --redirect" >&2
    PUBLIC_URL="http://$DOMAIN"
    COOKIE_SECURE="false"
    sed -i "s#^PUBLIC_URL=.*#PUBLIC_URL=$PUBLIC_URL#; s#^COOKIE_SECURE=.*#COOKIE_SECURE=$COOKIE_SECURE#" "$ENV_FILE"
  fi
}

configure_fail2ban() {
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
}

wait_for_api() {
  log "Waiting for the API health check…"
  for _ in $(seq 1 40); do
    if curl -fsS -m 2 http://127.0.0.1:7000/healthz >/dev/null 2>&1; then break; fi
    sleep 1
  done
  if ! curl -fsS -m 3 http://127.0.0.1:7000/healthz >/dev/null 2>&1; then
    echo "BPanel API did not become healthy. Inspect:" >&2
    echo "  journalctl -u bpanel-api -n 100 --no-pager" >&2
    exit 1
  fi
}

install_backup_job() {
  install -m 0755 "$APP_DIR/deploy/bpanel-backup.sh" /usr/local/sbin/bpanel-backup
  echo "15 3 * * * root /usr/local/sbin/bpanel-backup >/dev/null 2>&1" > /etc/cron.d/bpanel-backup
  chmod 0644 /etc/cron.d/bpanel-backup
}

write_credentials() {
  cat > /root/.bpanel-credentials <<EOF
BPanel URL: $PUBLIC_URL
Admin email: $ADMIN_EMAIL
Admin password: $ADMIN_PASSWORD
Local API: http://127.0.0.1:7000
EOF
  if [[ -n "$NODE_ID" ]]; then
    echo "Node: $NODE_ID" >> /root/.bpanel-credentials
  fi
  echo "Config: $ENV_FILE" >> /root/.bpanel-credentials
  chmod 600 /root/.bpanel-credentials
}

print_panel_summary() {
  echo
  if [[ "$MODE" == "both" ]]; then
    echo "BPanel is installed."
  else
    echo "BPanel control plane is installed."
  fi
  echo "  URL:      $PUBLIC_URL"
  echo "  Admin:    $ADMIN_EMAIL"
  echo "  Password: stored in /root/.bpanel-credentials (mode 0600)"
  echo "  Health:   $(curl -fsS -m 3 http://127.0.0.1:7000/healthz)"
  echo
  echo "Production checklist: point DNS at this host, keep 8443 on a private network,"
  echo "enable a firewall, and change the bootstrap password after first login."
}

print_agent_summary() {
  local host_hint
  host_hint="$(hostname -I 2>/dev/null | awk '{print $1}')"
  echo
  echo "BPanel node agent is installed."
  echo "  Node ID:  $NODE_ID"
  echo "  Bind:     $AGENT_BIND"
  echo "  Config:   $AGENT_FILE (mode 0600)"
  if [[ "${AGENT_SECRET_GENERATED:-0}" == "1" ]]; then
    echo
    echo "  =================================================================="
    echo "   NODE SECRET — generated now, shown once. Copy it into the panel."
    echo "  =================================================================="
    echo "   $AGENT_SECRET"
    echo "  =================================================================="
  fi
  echo
  echo "Next: add this node in the panel."
  echo "  1. Open the panel and go to Nodes → Add node."
  echo "  2. Address: the public or WireGuard IP of this host (${host_hint:-not 127.0.0.1})."
  echo "  3. Port: 8443"
  echo "  4. Node ID: $NODE_ID"
  if [[ "${AGENT_SECRET_GENERATED:-0}" == "1" ]]; then
    echo "  5. Node secret: the generated value printed above."
  elif [[ "${AGENT_SECRET_REUSED:-0}" == "1" ]]; then
    echo "  5. Node secret: the existing secret already in $AGENT_FILE (not printed)."
  else
    echo "  5. Node secret: the BPANEL_NODE_SECRET value you provided."
  fi
  echo "  6. Save, then use Test connection on the node row to verify port 8443."
  echo
  if [[ "$AGENT_BIND" == 127.0.0.1:* ]]; then
    echo "Note: the agent listens on loopback only. Use BPANEL_AGENT_BIND with the"
    echo "WireGuard or private address if the panel runs on another host."
  fi
  echo "Keep port 8443 private: allow only the panel host or the WireGuard address."
}

install_panel_only() {
  install_nodejs
  ensure_user_and_dirs
  fetch_source
  enable_hosting_services
  setup_panel_secrets
  write_api_env
  build_sources
  install_api_unit
  run_migrations
  configure_panel_nginx
  request_panel_certificate
  systemctl daemon-reload
  systemctl enable --now bpanel-api
  configure_fail2ban
  wait_for_api
  install_backup_job
  write_credentials
  print_panel_summary
}

install_agent_only() {
  install_php
  install_hosting_packages
  install_wp_cli
  install_mail_av
  install_rust
  ensure_user_and_dirs
  fetch_source
  enable_hosting_services
  enable_agent_edge
  build_sources
  configure_agent_identity
  install_agent_binary
  systemctl daemon-reload
  # Re-runs must pick up a rewritten agent.toml, so enable then restart.
  systemctl enable bpanel-agent
  systemctl restart bpanel-agent
  configure_fail2ban
  print_agent_summary
}

install_both() {
  install_php
  install_hosting_packages
  install_wp_cli
  install_mail_av
  install_nodejs
  install_rust
  ensure_user_and_dirs
  fetch_source
  enable_hosting_services
  setup_panel_secrets
  write_api_env
  build_sources
  install_api_unit
  install_agent_binary
  run_migrations
  install_local_node
  configure_panel_nginx
  request_panel_certificate
  systemctl daemon-reload
  systemctl enable --now bpanel-agent
  systemctl enable --now bpanel-api
  configure_fail2ban
  wait_for_api
  install_backup_job
  write_credentials
  print_panel_summary
}

main() {
  parse_args "$@"
  select_mode
  log "Install mode: $MODE"
  preflight
  install_base_packages
  case "$MODE" in
    panel) install_panel_only ;;
    agent) install_agent_only ;;
    both) install_both ;;
  esac
}

main "$@"