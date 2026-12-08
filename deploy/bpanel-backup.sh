#!/usr/bin/env bash
set -euo pipefail
umask 077

# shellcheck source=/dev/null
source /etc/bpanel/api.env
install -d -m 0700 /var/backups/bpanel
stamp="$(date -u +%Y%m%dT%H%M%SZ)"

pg_dump "$DATABASE_URL" | gzip -9 > "/var/backups/bpanel/db-${stamp}.sql.gz"

# Key material must never travel with the ciphertext it protects: the old
# config-*.tar.gz bundled ENCRYPTION_KEY, SESSION_SECRET and the node agent
# secret next to the database dump, so one archive yielded every secret.
find /var/backups/bpanel -maxdepth 1 -name 'config-*.tar.gz' -delete

find /var/backups/bpanel -type f -mtime +7 -delete
