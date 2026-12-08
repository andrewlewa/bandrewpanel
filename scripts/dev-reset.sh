#!/usr/bin/env bash
# Destructive reset for the BPanel dev VPS. Removes BPanel artifacts and the
# control-plane database so each installer mode starts from the same state.
# It deliberately does NOT touch SSH, tenant home directories, or apt packages.
set -euo pipefail

log() { echo "[reset] $*"; }

log "stopping BPanel units"
systemctl disable --now bpanel-api bpanel-agent 2>/dev/null || true

log "removing units and binaries"
rm -f /etc/systemd/system/bpanel-api.service /etc/systemd/system/bpanel-agent.service
rm -rf /etc/systemd/system/bpanel-api.service.d
rm -f /usr/local/bin/bpanel-agent
systemctl daemon-reload

log "removing install tree and state"
rm -rf /opt/bpanel /etc/bpanel /var/lib/bpanel

log "removing panel nginx vhosts"
rm -f /etc/nginx/sites-enabled/bpanel /etc/nginx/sites-enabled/bpanel.conf
rm -f /etc/nginx/sites-available/bpanel /etc/nginx/sites-available/bpanel.conf
if nginx -t >/dev/null 2>&1; then systemctl reload nginx; fi

log "dropping the panel database and role"
if systemctl is-active --quiet postgresql; then
  runuser -u postgres -- psql -v ON_ERROR_STOP=0 -c "DROP DATABASE IF EXISTS bpanel" >/dev/null 2>&1 || true
  runuser -u postgres -- psql -v ON_ERROR_STOP=0 -c "DROP ROLE IF EXISTS bpanel" >/dev/null 2>&1 || true
fi

log "removing generated agent state and credentials"
rm -f /root/.bpanel-credentials /etc/letsencrypt/renewal-hooks/deploy/reload-mail.sh

log "reset complete"