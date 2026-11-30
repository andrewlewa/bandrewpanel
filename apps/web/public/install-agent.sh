#!/usr/bin/env bash
# Installs the BPanel node agent from the latest GitHub release.
# Usage: curl -fsSL https://<panel>/install-agent.sh | sudo bash
# Then write /etc/bpanel/agent.toml with the node id + secret.
set -euo pipefail

if [[ $EUID -ne 0 ]]; then echo "Run as root." >&2; exit 1; fi
ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64) ARCH=x86_64 ;;
  *) echo "This release currently ships x86_64 binaries; build the agent from source for $ARCH." >&2; exit 1 ;;
esac

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
BASE="https://github.com/andrewlewa/bandrewpanel/releases/latest/download"
FILE="bpanel-agent-linux-${ARCH}.tar.gz"
curl -fsSL "$BASE/$FILE" -o "$TMP/$FILE"
curl -fsSL "$BASE/$FILE.sha256" -o "$TMP/$FILE.sha256"
(cd "$TMP" && sha256sum -c "$FILE.sha256")
tar -xzf "$TMP/$FILE" -C "$TMP"
install -m 0755 "$TMP/bpanel-agent" /usr/local/bin/bpanel-agent
install -d -o root -g root -m 0700 /etc/bpanel
cat > /etc/systemd/system/bpanel-agent.service <<'EOF'
[Unit]
Description=BPanel node agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=/usr/local/bin/bpanel-agent serve
Restart=on-failure
RestartSec=3
LimitNOFILE=1048576
User=root
Group=root
PrivateTmp=yes
ReadWritePaths=/etc /home /var /run /root

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable bpanel-agent
echo "Agent binary installed. Create /etc/bpanel/agent.toml (mode 0600), then:"
echo "  systemctl restart bpanel-agent"
