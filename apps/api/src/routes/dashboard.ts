import type { FastifyInstance } from 'fastify';
import { query } from '../db.js';
import { auth, accountScopeSql } from '../lib/acl.js';

export async function dashboardRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/dashboard', async (req, reply) => {
    const a = auth(req);
    const scope = accountScopeSql('a', 1, a.userId, a.role);

    if (a.role === 'client') {
      const accounts = await query(
        `SELECT a.id, a.username, a.domain, a.status, a.node_id, a.home_dir, a.disk_used_mb, a.bandwidth_used_mb, a.inodes_used,
                p.name AS package_name, p.disk_mb, p.bandwidth_mb, p.max_email, p.max_databases, p.max_ftp, p.max_domains, p.max_cron,
                p.cpu_percent, p.memory_mb, p.max_processes, n.name AS node_name, n.status AS node_status
         FROM accounts a LEFT JOIN packages p ON p.id = a.package_id LEFT JOIN nodes n ON n.id = a.node_id
         WHERE ${scope.sql} AND a.status <> 'terminated' ORDER BY a.created_at LIMIT 1`,
        scope.params,
      );
      const account = accounts.rows[0];
      if (!account) return reply.send({ ok: true, data: { account: null, counts: {}, recent: [], notices: [] } });
      const counts = await query<{ domains: string; emails: string; databases: string; ftp: string; cron: string }>(
        `SELECT
          (SELECT count(*)::text FROM domains WHERE account_id = $1) AS domains,
          (SELECT count(*)::text FROM mail_accounts ma JOIN mail_domains md ON md.id = ma.mail_domain_id WHERE md.account_id = $1) AS emails,
          (SELECT count(*)::text FROM databases WHERE account_id = $1) AS databases,
          (SELECT count(*)::text FROM ftp_accounts WHERE account_id = $1) AS ftp,
          (SELECT count(*)::text FROM cron_jobs WHERE account_id = $1) AS cron`,
        [account.id],
      );
      const recent = await query('SELECT action, target_type, metadata, created_at FROM audit_logs WHERE account_id = $1 ORDER BY created_at DESC LIMIT 8', [account.id]);
      const notices = await query('SELECT id, severity, title, body, created_at FROM notifications WHERE user_id = $1 AND read_at IS NULL ORDER BY created_at DESC LIMIT 5', [a.userId]);
      const ssl = await query("SELECT domain, status, expires_at FROM ssl_certificates WHERE account_id = $1 AND status = 'active' ORDER BY expires_at", [account.id]);
      const domains = await query('SELECT name, type, ssl_status FROM domains WHERE account_id = $1 ORDER BY created_at', [account.id]);
      const usage = await query('SELECT day, bytes_in, bytes_out FROM bandwidth_daily WHERE account_id = $1 AND day > current_date - 30 ORDER BY day', [account.id]);
      return reply.send({
        ok: true,
        data: {
          account,
          counts: Object.fromEntries(Object.entries(counts.rows[0] ?? {}).map(([k, v]) => [k, Number(v)])),
          recent: recent.rows,
          notices: notices.rows,
          ssl: ssl.rows,
          domains: domains.rows,
          bandwidth: usage.rows,
        },
      });
    }

    if (a.role === 'reseller') {
      const resellerTotals = await query<Record<string, string>>(
        `SELECT
          count(*) FILTER (WHERE a.status = 'active')::text AS accounts_active,
          count(*) FILTER (WHERE a.status = 'suspended')::text AS accounts_suspended,
          count(*) FILTER (WHERE a.status = 'pending')::text AS accounts_pending,
          (SELECT count(*)::text FROM domains d JOIN accounts x ON x.id = d.account_id WHERE ${accountScopeSql('x', 1, a.userId, a.role).sql} AND x.status <> 'terminated') AS domains,
          (SELECT count(*)::text FROM mail_accounts ma JOIN mail_domains md ON md.id = ma.mail_domain_id JOIN accounts x ON x.id = md.account_id WHERE ${accountScopeSql('x', 1, a.userId, a.role).sql} AND x.status <> 'terminated') AS mailboxes,
          (SELECT count(*)::text FROM databases d JOIN accounts x ON x.id = d.account_id WHERE ${accountScopeSql('x', 1, a.userId, a.role).sql} AND x.status <> 'terminated') AS databases,
          (SELECT count(*)::text FROM dns_zones z JOIN accounts x ON x.id = z.account_id WHERE ${accountScopeSql('x', 1, a.userId, a.role).sql} AND x.status <> 'terminated') AS zones
         FROM accounts a WHERE ${scope.sql}`,
        scope.params,
      );
      const resellerNodes = await query(
        `SELECT DISTINCT n.id, n.name, n.status, n.roles, n.metrics, n.last_heartbeat_at, n.version
         FROM nodes n JOIN accounts a ON a.node_id = n.id WHERE ${scope.sql} ORDER BY n.name`,
        scope.params,
      );
      const resellerAccounts = await query(
        `SELECT a.id, a.username, a.domain, a.status, a.disk_used_mb, a.bandwidth_used_mb, a.created_at, a.suspended_at,
                p.name AS package_name, n.name AS node_name, u.email AS owner_email
         FROM accounts a LEFT JOIN packages p ON p.id = a.package_id LEFT JOIN nodes n ON n.id = a.node_id LEFT JOIN users u ON u.id = a.user_id
         WHERE ${scope.sql} AND a.status <> 'terminated' ORDER BY a.created_at DESC LIMIT 12`,
        scope.params,
      );
      const resellerTop = await query(
        `SELECT a.id, a.username, a.domain, a.disk_used_mb, a.bandwidth_used_mb, p.disk_mb,
                CASE WHEN p.disk_mb > 0 THEN round((a.disk_used_mb::numeric / p.disk_mb) * 100, 1) ELSE 0 END AS disk_percent
         FROM accounts a LEFT JOIN packages p ON p.id = a.package_id WHERE ${scope.sql} AND a.status = 'active' ORDER BY a.disk_used_mb DESC LIMIT 8`,
        scope.params,
      );
      const resellerJobs = await query(
        `SELECT j.id, j.type, j.status, j.error, j.created_at, a.domain, a.username
         FROM jobs j LEFT JOIN accounts a ON a.id = j.account_id
         WHERE a.id IN (SELECT id FROM accounts x WHERE ${accountScopeSql('x', 1, a.userId, a.role).sql}) ORDER BY j.created_at DESC LIMIT 10`,
        scope.params,
      );
      return reply.send({
        ok: true,
        data: {
          totals: Object.fromEntries(Object.entries(resellerTotals.rows[0] ?? {}).map(([k, v]) => [k, Number(v)])),
          nodes: resellerNodes.rows,
          recent_jobs: resellerJobs.rows,
          security: [],
          top_accounts: resellerTop.rows,
          service_issues: [],
          accounts: resellerAccounts.rows,
        },
      });
    }

    const totals = await query<Record<string, string>>(
      `SELECT
        (SELECT count(*)::text FROM accounts WHERE status = 'active') AS accounts_active,
        (SELECT count(*)::text FROM accounts WHERE status = 'suspended') AS accounts_suspended,
        (SELECT count(*)::text FROM accounts WHERE status = 'pending') AS accounts_pending,
        (SELECT count(DISTINCT a.user_id)::text FROM accounts a JOIN users u ON u.id = a.user_id WHERE a.status <> 'terminated' AND u.role = 'client') AS clients,
        (SELECT count(DISTINCT a.user_id)::text FROM accounts a JOIN users u ON u.id = a.user_id WHERE a.status <> 'terminated' AND u.role = 'reseller') AS resellers,
        (SELECT count(*)::text FROM nodes) AS nodes,
        (SELECT count(*)::text FROM nodes WHERE status = 'online') AS nodes_online,
        (SELECT count(*)::text FROM domains d JOIN accounts a ON a.id = d.account_id WHERE a.status <> 'terminated') AS domains,
        (SELECT count(*)::text FROM mail_accounts ma JOIN mail_domains md ON md.id = ma.mail_domain_id JOIN accounts a ON a.id = md.account_id WHERE a.status <> 'terminated') AS mailboxes,
        (SELECT count(*)::text FROM mail_domains md JOIN accounts a ON a.id = md.account_id WHERE a.status <> 'terminated') AS mail_domains,
        (SELECT count(*)::text FROM databases d JOIN accounts a ON a.id = d.account_id WHERE a.status <> 'terminated') AS databases,
        (SELECT count(*)::text FROM dns_zones z JOIN accounts a ON a.id = z.account_id WHERE a.status <> 'terminated') AS zones`,
    );
    const nodes = await query('SELECT id, name, status, roles, metrics, last_heartbeat_at, version FROM nodes ORDER BY is_default DESC, name');
    const recentJobs = await query(
      `SELECT j.id, j.type, j.status, j.progress, j.error, j.created_at, a.domain, a.username
       FROM jobs j LEFT JOIN accounts a ON a.id = j.account_id ORDER BY j.created_at DESC LIMIT 10`,
    );
    const security = await query('SELECT id, type, severity, ip, detail, created_at FROM security_events ORDER BY created_at DESC LIMIT 8');
    const topAccounts = await query(
      `SELECT a.id, a.username, a.domain, a.disk_used_mb, a.bandwidth_used_mb, p.disk_mb,
              CASE WHEN p.disk_mb > 0 THEN round((a.disk_used_mb::numeric / p.disk_mb) * 100, 1) ELSE 0 END AS disk_percent
       FROM accounts a LEFT JOIN packages p ON p.id = a.package_id WHERE a.status = 'active' ORDER BY a.disk_used_mb DESC LIMIT 8`,
    );
    const services = await query(
      `SELECT node_id, name, status, last_checked_at FROM services
       WHERE status <> 'active' AND name = ANY($1::text[])
       ORDER BY last_checked_at DESC LIMIT 10`,
      [['nginx', 'php8.5-fpm', 'php8.4-fpm', 'php8.3-fpm', 'postfix', 'dovecot', 'bind9', 'named', 'postgresql', 'mariadb', 'mysql']],
    );
    const accounts = await query(
      `SELECT a.id, a.username, a.domain, a.status, a.disk_used_mb, a.bandwidth_used_mb, a.created_at, a.suspended_at,
              p.name AS package_name, n.name AS node_name, u.email AS owner_email
       FROM accounts a LEFT JOIN packages p ON p.id = a.package_id LEFT JOIN nodes n ON n.id = a.node_id LEFT JOIN users u ON u.id = a.user_id
       WHERE ${scope.sql} AND a.status <> 'terminated' ORDER BY a.created_at DESC LIMIT 12`,
      scope.params,
    );
    return reply.send({
      ok: true,
      data: {
        totals: Object.fromEntries(Object.entries(totals.rows[0] ?? {}).map(([k, v]) => [k, Number(v)])),
        nodes: nodes.rows,
        recent_jobs: recentJobs.rows,
        security: security.rows,
        top_accounts: topAccounts.rows,
        service_issues: services.rows,
        accounts: accounts.rows,
      },
    });
  });

  app.get('/api/v1/dashboard/summary', async (req, reply) => {
    const a = auth(req);
    const scope = accountScopeSql('a', 1, a.userId, a.role);
    const res = await query(
      `SELECT count(*)::int AS accounts, count(*) FILTER (WHERE status = 'active')::int AS active,
              coalesce(sum(disk_used_mb),0)::bigint AS disk_mb, coalesce(sum(bandwidth_used_mb),0)::bigint AS bandwidth_mb
       FROM accounts a WHERE ${scope.sql}`,
      scope.params,
    );
    return reply.send({ ok: true, data: res.rows[0] });
  });
}
