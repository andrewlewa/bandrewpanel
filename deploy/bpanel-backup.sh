#!/usr/bin/env bash
set -euo pipefail
umask 077

# shellcheck source=/dev/null
source /etc/bpanel/api.env
install -d -m 0700 /var/backups/bpanel
stamp="$(date -u +%Y%m%dT%H%M%SZ)"

pg_dump "$DATABASE_URL" | gzip -9 > "/var/backups/bpanel/db-${stamp}.sql.gz"
tar -czf "/var/backups/bpanel/config-${stamp}.tar.gz" \
  -C / etc/bpanel/api.env etc/bpanel/agent.toml

find /var/backups/bpanel -type f -mtime +7 -delete
