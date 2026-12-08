#!/usr/bin/env bash
# Factory-style reset for the disposable BPanel dev VPS: return the host to a
# state close to a freshly provisioned Ubuntu box, while keeping SSH access and
# the installer checkout at /root/bpanel-src.
set -uo pipefail

log() { echo "[factory-reset] $*"; }

log "stopping services"
systemctl disable --now bpanel-api bpanel-agent 2>/dev/null || true
for svc in nginx openlitespeed lsws postgresql redis-server postfix dovecot bind9 named vsftpd fail2ban; do
  systemctl disable --now "$svc" 2>/dev/null || true
done

log "removing BPanel artifacts"
rm -rf /opt/bpanel /etc/bpanel /var/lib/bpanel
rm -f /etc/systemd/system/bpanel-api.service /etc/systemd/system/bpanel-agent.service
rm -rf /etc/systemd/system/bpanel-api.service.d
rm -f /usr/local/bin/bpanel-agent
systemctl daemon-reload

log "removing hosting configuration and data"
rm -rf /usr/local/lsws /etc/nginx /etc/postgresql /var/lib/postgresql \
       /etc/redis /var/lib/redis /etc/postfix /etc/dovecot /var/vmail \
       /etc/bind /var/lib/bind /var/cache/bind /etc/letsencrypt /etc/php /var/lib/php \
       /etc/vsftpd.conf /etc/vsftpd.conf.bak.* /var/log/nginx /var/log/postgresql
rm -f /etc/nginx.conf

log "purging hosting packages (no autoremove)"
packages=()
for p in openlitespeed nginx nginx-common nginx-core postgresql postgresql-client \
         postgresql-16 postgresql-common redis-server redis-tools postfix dovecot-core \
         dovecot-imapd dovecot-pop3d bind9 bind9-utils bind9-dnsutils vsftpd certbot \
         python3-certbot-nginx quota fail2ban; do
  if dpkg -s "$p" >/dev/null 2>&1; then packages+=("$p"); fi
done
if ((${#packages[@]})); then
  DEBIAN_FRONTEND=noninteractive apt-get purge -y --no-auto-remove "${packages[@]}" >/dev/null 2>&1 || true
fi
for p in $(dpkg-query -W -f='${Package}\n' 'php*-*' 'lsphp*' 2>/dev/null); do
  DEBIAN_FRONTEND=noninteractive apt-get purge -y --no-auto-remove "$p" >/dev/null 2>&1 || true
done

log "removing test tenants"
for u in bandrew bandrew1 bandrew6 demo; do
  if id "$u" >/dev/null 2>&1; then
    userdel -r "$u" >/dev/null 2>&1 || true
  fi
done

log "removing leftover drop-ins and logs"
rm -rf /etc/ssh/sshd_config.d/00-bpanel-hardening.conf.bak
rm -f /var/log/bpanel-mode-test.log

log "verifying listeners"
ss -lntp | grep -E ':80 |:443 |:8080 |:8443 |:7000 |:993 |:25 ' && log "listeners still present" || log "no hosting listeners"

log "factory reset complete; /root/bpanel-src is kept for reinstalling"