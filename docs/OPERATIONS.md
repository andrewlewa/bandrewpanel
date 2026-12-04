# Operating BPanel

## Services

| Unit | Role | Logs |
| --- | --- | --- |
| `bpanel-api` | Fastify control plane, web UI, scheduler | `journalctl -u bpanel-api` |
| `bpanel-agent` | privileged node operations | `journalctl -u bpanel-agent` |
| `postgresql` | panel state | `journalctl -u postgresql` |
| `redis-server` | distributed rate-limit store | `journalctl -u redis-server` |
| `nginx` | panel reverse proxy and hosted sites | `/var/log/nginx/` |
| `php*-fpm` | per-account PHP pools | `journalctl -u php8.5-fpm` |
| `bind9` | authoritative DNS | `/var/log/syslog`, `named-checkzone` |
| `postfix` / `dovecot` | mail | `/var/log/mail.log` |

`GET /healthz` returns `database` and `redis` state. It returns `503` when
PostgreSQL is unavailable, or when `REDIS_URL` is configured but Redis is down.

## Daily checks

```bash
curl -fsS https://panel.example.com/healthz | jq
systemctl --failed
df -h / /home /var
redis-cli ping
sudo -u postgres psql -d bpanel -c "select count(*) from accounts where status='active'"
```

The dashboard surfaces fleet health, service issues, account usage and recent
jobs. The audit log is append-only and hash-chained; use **Audit Log → Verify**
after any incident.

## Backups

Account backups are created by the agent under `/var/backups/bpanel/<account>/`
and stored with SHA-256 checksums. Scheduled backups run from the control plane
every minute and respect each account's frequency, hour, and retention. Off-site
copies support S3-compatible storage, SFTP, FTP and WebDAV through rclone.

The installer also installs `/usr/local/sbin/bpanel-backup` and a daily 03:15
cron entry. It writes a gzipped PostgreSQL dump and a tarball of
`/etc/bpanel` to `/var/backups/bpanel/` and keeps seven days. Run it manually
with `sudo /usr/local/sbin/bpanel-backup`.

Back up the control plane itself:

```bash
sudo -u postgres pg_dump -Fc bpanel > /var/backups/bpanel-control-$(date +%F).dump
sudo tar -C /etc -czf /var/backups/bpanel-etc-$(date +%F).tgz bpanel nginx/sites-available nginx/sites-enabled
```

Test a restore on a non-production host. A backup that has never been restored
is only a hypothesis.

## Certificate renewal

The scheduler checks active certificates every six hours and renews those within
30 days of expiry. Let's Encrypt issuance requires a working HTTP-01 challenge:
port 80 must be reachable and the DNS record must resolve to the node. Self-signed
certificates are renewed locally. Manual renewal:

```bash
curl -X POST -b cookie.txt -H "x-csrf-token: $CSRF" \
  https://panel.example.com/api/v1/ssl/CERT_ID/renew
```

## Resource limits

Each account has a systemd slice (`user-<uid>.slice`) for CPU, memory and task
limits, plus an ext4 project/user quota for disk. Verify on a node:

```bash
systemctl status user-$(id -u accountname).slice
repquota -s /home
```

A package change calls `users.limits.set` and `users.quota.set`; disk usage is
reconciled by the poller.

## Mail

- Postfix virtual maps live in `/etc/postfix/bpanel/`.
- Dovecot passwd-file is `/etc/dovecot/bpanel/users` (`0640 root:dovecot`).
- Mail data is `/var/vmail/<domain>/<mailbox>/Maildir`.
- Sieve scripts are generated per mailbox at `~/sieve/bpanel.sieve`.
- Test authentication with `doveadm auth test user@example.com`.
- Inspect the queue in **Email → Mail queue** (admin only) or `postqueue -p`.

Spam-to-Junk rules expect an `X-Spam-Flag: YES` header from SpamAssassin or
Rspamd. BPanel ships the Sieve rule and per-domain toggle; the filtering daemon
is a node integration.

## DNS

Zones are written to BIND and validated with `named-checkzone` and
`named-checkconf` before reload. DNSSEC uses an inline-signing policy managed by
the agent. If a zone fails validation the API returns the validator output and
does not reload BIND.

For a publicly resolvable zone, set `dns.ns1`, `dns.ns2` and `dns.public_ip` in
**Settings**, create parent-zone A records for both nameserver names, and
delegate the child zone at its registrar with NS records to those nameservers.
The generated apex A records use `dns.public_ip`, not the agent's loopback
address.

```bash
dig +short @1.1.1.1 example.com NS
dig +short @1.1.1.1 example.com A
sudo named-checkconf
sudo named-checkzone example.com /etc/bind/zones/db.example.com
sudo rndc reload
```

## PHP-FPM lifecycle

Each hosting account with PHP gets `/etc/php/<version>/fpm/pool.d/bpanel-<user>.conf`.
The agent verifies the system user exists, prunes pools whose user no longer
exists, removes its own pool if a reload fails, and removes pools on account
deletion. If a node has a stale pool from an older version, remove it and run
`php-fpm<version> -t` before reloading.

## Job queue and concurrency

Background jobs are stored in PostgreSQL and executed by four workers. Provisioning
and termination of the same account are serialized by a PostgreSQL advisory lock,
so the API can run more than one replica. A terminated account cannot be
reactivated by an in-flight provision.

## Upgrades and rollback

1. Snapshot PostgreSQL and `/etc/bpanel`.
2. Pull the tagged release, build, install the new agent binary.
3. Restart `bpanel-api`, then `bpanel-agent`.
4. Verify `/healthz`, login, node heartbeat, and one test account operation.
5. If necessary, restore the database dump and redeploy the previous tag.

## Incident checklist

- Rotate compromised node secrets in **Nodes → Rotate secret** and update the
  agent config.
- Revoke sessions and API tokens from **Profile & Security**.
- Inspect `security_events`, `audit_logs`, and nginx/mail logs.
- Block source IPs in **Security Center → IP rules**.
- If a node is untrusted, remove it from the fleet before rotating control-plane
  secrets.
