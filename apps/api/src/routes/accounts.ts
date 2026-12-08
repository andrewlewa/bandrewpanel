import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { domainSchema, usernameSchema } from '@bpanel/shared';
import { query, readPage, pageResult, tx } from '../db.js';
import { auth, assertAccountAccess, accountScopeSql, clientIp, requireRole } from '../lib/acl.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { hashPassword, encrypt, randomPassword, passwordIssues, decrypt } from '../lib/crypto.js';
import { agentCall, getAgentNode, probeNode } from '../lib/agent.js';
import { provisionAccount, suspendAccount, unsuspendAccount, terminateAccount, applyPackage, syncZone, syncMailDomain } from '../lib/provision.js';
import { loadUser, createSession, setSessionCookie, sessionInfo } from '../lib/session.js';
import { getSetting } from '../lib/settings.js';
import { choosePhpVersion, phpVersionsForNode } from '../lib/php.js';
import { randomBytes } from 'node:crypto';

const createSchema = z.object({
  username: usernameSchema,
  domain: domainSchema,
  package_id: z.string().uuid(),
  node_id: z.string().uuid().optional(),
  email: z.string().email().max(254).transform((v) => v.toLowerCase()),
  password: z.string().min(12).max(200).optional(),
  full_name: z.string().trim().max(120).optional(),
  reseller_id: z.string().uuid().optional(),
  php_version: z.string().regex(/^\d+\.\d+$/).optional(),
  create_dns: z.boolean().default(true),
  create_mail: z.boolean().default(true),
});

function usernameForUser(base: string): string {
  return base.slice(0, 16);
}

async function pickNode(requested?: string): Promise<{ id: string; name: string; address: string }> {
  if (requested) {
    const res = await query<{ id: string; name: string; address: string; status: string; roles: string[] }>('SELECT id, name, address, status, roles FROM nodes WHERE id = $1', [requested]);
    const node = res.rows[0];
    if (!node) throw notFound('Node');
    if (node.status === 'maintenance') throw badRequest('That node is in maintenance mode');
    return node;
  }
  const res = await query<{ id: string; name: string; address: string }>(
    `SELECT n.id, n.name, n.address,
       (SELECT count(*)::int FROM accounts a WHERE a.node_id = n.id AND a.status <> 'terminated') AS used
     FROM nodes n
     WHERE n.status = 'online' AND 'web' = ANY(n.roles)
     ORDER BY n.is_default DESC, used ASC LIMIT 1`,
  );
  const node = res.rows[0];
  if (!node) throw badRequest('No online web node is available. Add a node and make sure its agent is running.');
  return node;
}

export async function accountRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: Record<string, string> }>('/api/v1/accounts', async (req, reply) => {
    const a = auth(req);
    const page = readPage(req.query);
    const scope = accountScopeSql('a', 1, a.userId, a.role);
    const params: unknown[] = scope.params;
    const where: string[] = [scope.sql];
    if (req.query.status) {
      const allowed = ['active', 'suspended', 'terminated', 'pending'];
      if (!allowed.includes(req.query.status)) throw badRequest('Invalid status filter');
      params.push(req.query.status);
      where.push(`a.status = $${params.length}`);
    }
    if (req.query.node_id) {
      params.push(req.query.node_id);
      where.push(`a.node_id = $${params.length}`);
    }
    if (req.query.q) {
      params.push(`%${req.query.q.toLowerCase()}%`);
      where.push(`(lower(a.username) LIKE $${params.length} OR lower(a.domain) LIKE $${params.length})`);
    }
    const whereSql = where.join(' AND ');
    const count = await query<{ count: string }>(`SELECT count(*)::text AS count FROM accounts a WHERE ${whereSql}`, params);
    const rows = await query(
      `SELECT a.id, a.username, a.domain, a.status, a.node_id, a.package_id, a.user_id, a.reseller_id, a.home_dir, a.ip,
              a.disk_used_mb, a.bandwidth_used_mb, a.inodes_used, a.created_at, a.suspended_at, a.provision_steps,
              n.name AS node_name, p.name AS package_name, p.disk_mb AS disk_limit_mb, p.bandwidth_mb AS bandwidth_limit_mb,
              u.email AS owner_email
       FROM accounts a
       LEFT JOIN nodes n ON n.id = a.node_id
       LEFT JOIN packages p ON p.id = a.package_id
       LEFT JOIN users u ON u.id = a.user_id
       WHERE ${whereSql}
       ORDER BY a.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, page.perPage, page.offset],
    );
    return reply.send({ ok: true, data: pageResult(rows.rows, Number(count.rows[0]?.count ?? 0), page) });
  });

  app.get<{ Params: { id: string } }>('/api/v1/accounts/:id', async (req, reply) => {
    const account = await assertAccountAccess(req, req.params.id);
    const full = await query(
      `SELECT a.*, n.name AS node_name, n.hostname AS node_hostname, n.status AS node_status, n.address AS node_address,
              p.name AS package_name, p.disk_mb AS disk_limit_mb, p.bandwidth_mb AS bandwidth_limit_mb,
              p.max_email, p.max_databases, p.max_ftp, p.max_domains, p.max_cron, p.cpu_percent, p.memory_mb, p.max_processes,
              u.email AS owner_email, u.full_name AS owner_name
       FROM accounts a
       LEFT JOIN nodes n ON n.id = a.node_id
       LEFT JOIN packages p ON p.id = a.package_id
       LEFT JOIN users u ON u.id = a.user_id
       WHERE a.id = $1`,
      [account.id],
    );
    const domains = await query('SELECT * FROM domains WHERE account_id = $1 ORDER BY created_at', [account.id]);
    const counts = await query<{ emails: string; databases: string; ftp: string; cron: string }>(
      `SELECT
        (SELECT count(*)::text FROM mail_accounts ma JOIN mail_domains md ON md.id = ma.mail_domain_id WHERE md.account_id = $1) AS emails,
        (SELECT count(*)::text FROM databases WHERE account_id = $1) AS databases,
        (SELECT count(*)::text FROM ftp_accounts WHERE account_id = $1) AS ftp,
        (SELECT count(*)::text FROM cron_jobs WHERE account_id = $1) AS cron`,
      [account.id],
    );
    const c = counts.rows[0];
    const ssl = await query("SELECT domain, status, expires_at FROM ssl_certificates WHERE account_id = $1", [account.id]);
    const { system_password_enc, ...safe } = full.rows[0] as Record<string, unknown>;
    return reply.send({
      ok: true,
      data: {
        ...safe,
        domains: domains.rows,
        counts: { emails: Number(c?.emails ?? 0), databases: Number(c?.databases ?? 0), ftp: Number(c?.ftp ?? 0), cron: Number(c?.cron ?? 0) },
        ssl: ssl.rows,
        system_password_set: Boolean(system_password_enc),
      },
    });
  });

  app.post<{ Body: z.infer<typeof createSchema> }>('/api/v1/accounts', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller');
    const body = createSchema.parse(req.body);
    const password = body.password ?? randomPassword(20);
    const issues = passwordIssues(password);
    if (issues.length) throw badRequest('The panel password does not meet the policy', issues);

    const pkg = await query('SELECT * FROM packages WHERE id = $1', [body.package_id]);
    if (!pkg.rows[0]) throw notFound('Package');
    const node = await pickNode(body.node_id);
    const publicDnsAddress = String((await getSetting<string>('dns.public_ip').catch(() => '')) ?? '').trim() || node.address;
    const resellerId = actor.role === 'reseller' ? actor.userId : body.reseller_id ?? null;

    const existingUser = await query<{ id: string; role: string; status: string; reseller_id: string | null }>('SELECT id, role, status, reseller_id FROM users WHERE email = $1', [body.email]);
    let userId: string | null = existingUser.rows[0]?.id ?? null;
    let createdUser = false;
    if (userId) {
      const u = existingUser.rows[0]!;
      if (u.role === 'admin') throw conflict('That email belongs to an administrator');
      if (actor.role === 'reseller') {
        // A reseller may only attach an existing customer that already belongs
        // to them. An unaffiliated client (reseller_id NULL) belongs to the
        // platform, not to whichever reseller types the address first.
        if (u.role !== 'client' || u.reseller_id !== actor.userId) {
          throw forbidden('That customer belongs to another reseller');
        }
      }
    } else {
      const taken = await query('SELECT 1 FROM users WHERE username = $1', [body.username]);
      const username = taken.rowCount ? `${usernameForUser(body.username)}${randomBytes(2).toString('hex')}` : usernameForUser(body.username);
      const inserted = await query<{ id: string }>(
        `INSERT INTO users (email, username, password_hash, role, status, full_name, reseller_id)
         VALUES ($1,$2,$3,'client','active',$4,$5) RETURNING id`,
        [body.email, username, await hashPassword(password), body.full_name ?? null, resellerId],
      );
      userId = inserted.rows[0]!.id;
      createdUser = true;
    }

    const result = await tx(async (client) => {
      const existing = await client.query('SELECT id FROM accounts WHERE username = $1 OR domain = $2', [body.username, body.domain]);
      if (existing.rowCount) throw conflict('That username or primary domain is already in use');
      const homeRoot = String(await getSetting('server.home_root').catch(() => '/home') ?? '/home');
      const home = `${homeRoot.replace(/\/$/, '')}/${body.username}`;
      const accountRes = await client.query<{ id: string }>(
        `INSERT INTO accounts (user_id, reseller_id, node_id, package_id, username, domain, home_dir, status, ip, php_version, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',$8,$9,$10) RETURNING id`,
        [userId, resellerId, node.id, body.package_id, body.username, body.domain, home, publicDnsAddress, body.php_version ?? null, null],
      );
      const accountId = accountRes.rows[0]!.id;
      const docroot = `${home}/public_html`;
      await client.query(
        `INSERT INTO domains (account_id, name, type, docroot, php_version) VALUES ($1,$2,'primary',$3,$4)`,
        [accountId, body.domain, docroot, body.php_version ?? null],
      );
      if (body.create_dns) {
        const zone = await client.query<{ id: string }>('INSERT INTO dns_zones (account_id, name, kind) VALUES ($1,$2,$3) RETURNING id', [accountId, body.domain, 'primary']);
        const zoneId = zone.rows[0]!.id;
        const ns1 = String((await getSetting<string>('dns.ns1').catch(() => null)) ?? 'ns1.bpanel.local');
        const ns2 = String((await getSetting<string>('dns.ns2').catch(() => null)) ?? 'ns2.bpanel.local');
        const records: Array<[string, string, string, number | null]> = [
          ['@', 'NS', ns1, null],
          ['@', 'NS', ns2, null],
          ['@', 'A', publicDnsAddress, null],
          ['www', 'A', publicDnsAddress, null],
          ['mail', 'A', publicDnsAddress, null],
          ['@', 'MX', `mail.${body.domain}`, 10],
          ['@', 'TXT', 'v=spf1 a mx ~all', null],
          ['_dmarc', 'TXT', `v=DMARC1; p=none; rua=mailto:postmaster@${body.domain}`, null],
        ];
        for (const [name, type, content, priority] of records) {
          await client.query('INSERT INTO dns_records (zone_id, name, type, content, priority) VALUES ($1,$2,$3,$4,$5)', [zoneId, name, type, content, priority]);
        }
      }
      if (body.create_mail) {
        await client.query('INSERT INTO mail_domains (account_id, domain) VALUES ($1,$2) ON CONFLICT DO NOTHING', [accountId, body.domain]);
      }
      if (userId) await client.query('UPDATE users SET account_id = COALESCE(account_id, $2), reseller_id = COALESCE(reseller_id, $3) WHERE id = $1', [userId, accountId, resellerId]);
      return { accountId, home };
    });

    await writeAudit({
      actorId: actor.userId, actorIp: clientIp(req), action: 'account.create', targetType: 'account', targetId: result.accountId, accountId: result.accountId, nodeId: node.id,
      metadata: { username: body.username, domain: body.domain, package: pkg.rows[0].name, created_user: createdUser },
    });

    try {
      const provision = await provisionAccount(result.accountId, actor.userId);
      const acc = await query('SELECT * FROM accounts WHERE id = $1', [result.accountId]);
      return reply.code(201).send({
        ok: true,
        data: {
          account: acc.rows[0],
          steps: provision.steps,
          initial_password: createdUser ? password : undefined,
          panel_user_created: createdUser,
        },
      });
    } catch (err) {
      const acc = await query('SELECT id, username, domain, status, provision_steps FROM accounts WHERE id = $1', [result.accountId]);
      const message = err instanceof Error ? err.message : 'Provisioning failed';
      return reply.code(502).send({
        ok: false,
        error: { code: 'provisioning_failed', message, details: { account: acc.rows[0], retry_endpoint: `/api/v1/accounts/${result.accountId}/reprovision` } },
      });
    }
  });

  app.post<{ Params: { id: string } }>('/api/v1/accounts/:id/reprovision', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller');
    const account = await assertAccountAccess(req, req.params.id);
    if (account.status === 'terminated') throw badRequest('That account is terminated');
    const provision = await provisionAccount(account.id, actor.userId);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'account.reprovision', targetType: 'account', targetId: account.id, accountId: account.id, nodeId: account.node_id });
    return reply.send({ ok: true, data: { steps: provision.steps } });
  });

  app.post<{ Params: { id: string }; Body: { reason?: string } }>('/api/v1/accounts/:id/suspend', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller');
    const account = await assertAccountAccess(req, req.params.id);
    const reason = z.object({ reason: z.string().trim().max(300).optional() }).parse(req.body ?? {}).reason ?? 'Suspended by administrator';
    if (account.status === 'suspended') return reply.send({ ok: true, data: { suspended: true, already: true } });
    await suspendAccount(account.id, reason, actor.userId);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'account.suspend', targetType: 'account', targetId: account.id, accountId: account.id, nodeId: account.node_id, metadata: { reason } });
    return reply.send({ ok: true, data: { suspended: true } });
  });

  app.post<{ Params: { id: string } }>('/api/v1/accounts/:id/unsuspend', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller');
    const account = await assertAccountAccess(req, req.params.id);
    await unsuspendAccount(account.id);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'account.unsuspend', targetType: 'account', targetId: account.id, accountId: account.id, nodeId: account.node_id });
    return reply.send({ ok: true, data: { suspended: false } });
  });

  app.post<{ Params: { id: string } }>('/api/v1/accounts/:id/terminate', async (req, reply) => {
    const actor = requireRole(req, 'admin');
    const account = await assertAccountAccess(req, req.params.id);
    if (account.status === 'terminated') return reply.send({ ok: true, data: { terminated: true, already: true } });
    await terminateAccount(account.id, actor.userId);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'account.terminate', targetType: 'account', targetId: account.id, accountId: account.id, nodeId: account.node_id, metadata: { username: account.username, domain: account.domain } });
    return reply.send({ ok: true, data: { terminated: true } });
  });

  app.post<{ Body: { action: 'suspend' | 'unsuspend' | 'terminate'; ids: string[]; reason?: string } }>('/api/v1/accounts/bulk', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller');
    const body = z.object({
      action: z.enum(['suspend', 'unsuspend', 'terminate']),
      ids: z.array(z.string().uuid()).min(1).max(100),
      reason: z.string().trim().max(300).optional(),
    }).parse(req.body);
    if (body.action === 'terminate' && actor.role !== 'admin') throw forbidden('Only an administrator can terminate accounts');
    const ids = [...new Set(body.ids)];
    const results: Array<{ id: string; ok: boolean; error?: string }> = [];
    for (const id of ids) {
      try {
        const account = await assertAccountAccess(req, id);
        if (body.action === 'suspend') {
          if (account.status !== 'suspended') await suspendAccount(account.id, body.reason?.trim() || 'Suspended by administrator', actor.userId);
        } else if (body.action === 'unsuspend') {
          if (account.status === 'suspended') await unsuspendAccount(account.id);
        } else {
          if (account.status !== 'terminated') await terminateAccount(account.id, actor.userId);
        }
        await writeAudit({
          actorId: actor.userId,
          actorIp: clientIp(req),
          action: `account.${body.action}`,
          targetType: 'account',
          targetId: account.id,
          accountId: account.id,
          nodeId: account.node_id,
          metadata: { bulk: true, reason: body.reason ?? null },
        });
        results.push({ id, ok: true });
      } catch (err) {
        results.push({ id, ok: false, error: err instanceof Error ? err.message : 'Operation failed' });
      }
    }
    return reply.send({ ok: true, data: { results, succeeded: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length } });
  });

  app.post<{ Params: { id: string }; Body: { package_id: string } }>('/api/v1/accounts/:id/package', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller');
    const account = await assertAccountAccess(req, req.params.id);
    const body = z.object({ package_id: z.string().uuid() }).parse(req.body);
    const pkg = await query('SELECT name FROM packages WHERE id = $1', [body.package_id]);
    if (!pkg.rows[0]) throw notFound('Package');
    await applyPackage(account.id, body.package_id);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'account.change_package', targetType: 'account', targetId: account.id, accountId: account.id, nodeId: account.node_id, metadata: { package: pkg.rows[0].name } });
    return reply.send({ ok: true, data: { package_id: body.package_id } });
  });

  app.post<{ Params: { id: string }; Body: { current?: string; password?: string } }>('/api/v1/accounts/:id/password', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller');
    const account = await assertAccountAccess(req, req.params.id);
    const body = z.object({ current: z.string().max(200).optional(), password: z.string().min(12).max(200).optional() }).parse(req.body ?? {});
    const isOwner = actor.role === 'client';
    if (isOwner && !body.current) throw badRequest('Enter your current password');
    if (isOwner) {
      const row = await query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [actor.userId]);
      const { verifyPassword } = await import('../lib/crypto.js');
      if (!row.rows[0] || !(await verifyPassword(row.rows[0].password_hash, body.current!))) throw badRequest('Current password is incorrect');
    }
    const password = body.password ?? randomPassword(20);
    const issues = passwordIssues(password);
    if (issues.length) throw badRequest('Password does not meet the policy', issues);
    const node = await getAgentNode(account.node_id);
    await agentCall(node, 'users.password', { username: account.username, password }, { timeoutMs: 30_000 });
    await query('UPDATE accounts SET system_password_enc = $2 WHERE id = $1', [account.id, encrypt(password)]);
    if (account.user_id) {
      await query('UPDATE users SET password_hash = $2, password_changed_at = now() WHERE id = $1', [account.user_id, await hashPassword(password)]);
      await query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND id <> $2', [account.user_id, actor.sessionId ?? null]);
    }
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'account.password', targetType: 'account', targetId: account.id, accountId: account.id, nodeId: account.node_id });
    return reply.send({ ok: true, data: { changed: true, password: body.password ? undefined : password } });
  });

  app.post<{ Params: { id: string } }>('/api/v1/accounts/:id/login-as', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller');
    const account = await assertAccountAccess(req, req.params.id);
    if (!account.user_id) throw badRequest('This account has no panel user');
    const user = await loadUser(account.user_id);
    if (user.status !== 'active') throw forbidden('That customer login is not active');
    const { token, csrf, expiresAt } = await createSession(user.id, req, { impersonatedBy: actor.userId, impersonatedAccount: account.id });
    setSessionCookie(reply, token, csrf, expiresAt);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'account.login_as', targetType: 'account', targetId: account.id, accountId: account.id, nodeId: account.node_id });
    return reply.send({ ok: true, data: await sessionInfo(user, csrf, true) });
  });

  app.get<{ Params: { id: string } }>('/api/v1/accounts/:id/usage', async (req, reply) => {
    const account = await assertAccountAccess(req, req.params.id);
    const node = await getAgentNode(account.node_id);
    const stats = await agentCall<{ disk_bytes: number; inodes: number; processes: number }>(node, 'users.stats', { username: account.username }, { timeoutMs: 60_000 });
    await query('UPDATE accounts SET disk_used_mb = $2, inodes_used = $3 WHERE id = $1', [account.id, Math.round(stats.disk_bytes / 1024 / 1024), stats.inodes]);
    const pkg = await query('SELECT disk_mb, bandwidth_mb, max_email, max_databases, max_ftp, max_domains, max_cron, max_processes, cpu_percent, memory_mb FROM packages WHERE id = $1', [account.package_id]);
    const limits = pkg.rows[0] ?? {};
    return reply.send({ ok: true, data: { ...stats, limits } });
  });

  app.patch<{ Params: { id: string }; Body: { notes?: string; php_version?: string } }>('/api/v1/accounts/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller');
    const account = await assertAccountAccess(req, req.params.id);
    const body = z.object({ notes: z.string().max(2000).optional(), php_version: z.string().regex(/^\d+\.\d+$/).optional() }).parse(req.body ?? {});
    if (body.notes !== undefined) await query('UPDATE accounts SET notes = $2 WHERE id = $1', [account.id, body.notes]);
    if (body.php_version) {
      const phpVersion = choosePhpVersion(body.php_version, null, await phpVersionsForNode(account.node_id));
      if (!phpVersion) throw badRequest('No PHP-FPM version is installed on this node');
      await query('UPDATE accounts SET php_version = $2 WHERE id = $1', [account.id, phpVersion]);
      await query('UPDATE domains SET php_version = $2 WHERE account_id = $1', [account.id, phpVersion]);
      const node = await getAgentNode(account.node_id);
      const domains = await query<{ name: string }>('SELECT name FROM domains WHERE account_id = $1', [account.id]);
      for (const d of domains.rows) {
        await agentCall(node, 'sites.php_version', { domain: d.name, php_version: phpVersion }, { timeoutMs: 60_000 });
      }
      await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'account.php_version', targetType: 'account', targetId: account.id, accountId: account.id, nodeId: account.node_id, metadata: { php_version: phpVersion } });
    }
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'account.update', targetType: 'account', targetId: account.id, accountId: account.id, metadata: body });
    return reply.send({ ok: true, data: { updated: true } });
  });

  app.get('/api/v1/resellers', async (req, reply) => {
    const actor = requireRole(req, 'admin');
    const res = await query(
      `SELECT u.id, u.email, u.username, u.full_name, u.status, u.created_at,
              (SELECT count(*)::int FROM accounts a WHERE a.reseller_id = u.id AND a.status <> 'terminated') AS account_count,
              (SELECT count(*)::int FROM users c WHERE c.reseller_id = u.id AND c.role = 'client') AS customer_count
       FROM users u WHERE u.role = 'reseller' ORDER BY u.created_at DESC`,
    );
    return reply.send({ ok: true, data: { items: res.rows } });
  });

  app.post<{ Body: { email: string; username: string; password: string; full_name?: string } }>('/api/v1/resellers', async (req, reply) => {
    const actor = requireRole(req, 'admin');
    const body = z.object({ email: z.string().email(), username: usernameSchema, password: z.string().min(12).max(200), full_name: z.string().max(120).optional() }).parse(req.body);
    const issues = passwordIssues(body.password);
    if (issues.length) throw badRequest('Password does not meet the policy', issues);
    const res = await query<{ id: string }>(
      `INSERT INTO users (email, username, password_hash, role, status, full_name)
       VALUES ($1,$2,$3,'reseller','active',$4) RETURNING id`,
      [body.email.toLowerCase(), body.username, await hashPassword(body.password), body.full_name ?? null],
    );
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'reseller.create', targetType: 'user', targetId: String(res.rows[0]?.id), metadata: { email: body.email } });
    return reply.code(201).send({ ok: true, data: { id: res.rows[0]?.id } });
  });

  app.post<{ Params: { id: string }; Body: { status: 'active' | 'suspended' } }>('/api/v1/resellers/:id/status', async (req, reply) => {
    const actor = requireRole(req, 'admin');
    const body = z.object({ status: z.enum(['active', 'suspended']) }).parse(req.body);
    const res = await query("UPDATE users SET status = $2 WHERE id = $1 AND role = 'reseller' RETURNING id", [req.params.id, body.status]);
    if (!res.rowCount) throw notFound('Reseller');
    if (body.status === 'suspended') await query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [req.params.id]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'reseller.status', targetType: 'user', targetId: req.params.id, metadata: body });
    return reply.send({ ok: true, data: { status: body.status } });
  });

  app.post<{ Params: { id: string }; Body: { domain: string } }>('/api/v1/accounts/:id/primary-domain', async (req, reply) => {
    const actor = requireRole(req, 'admin');
    const account = await assertAccountAccess(req, req.params.id);
    const body = z.object({ domain: domainSchema }).parse(req.body);
    const current = await query<{ id: string; name: string; docroot: string }>("SELECT id, name, docroot FROM domains WHERE account_id = $1 AND type = 'primary'", [account.id]);
    if (!current.rows[0]) throw badRequest('Primary domain not found');
    const taken = await query('SELECT 1 FROM dns_zones WHERE name = $1', [body.domain]);
    if (taken.rowCount) throw conflict('That domain is already managed');
    const node = await getAgentNode(account.node_id);
    await agentCall(node, 'sites.delete', { domain: current.rows[0].name }, { timeoutMs: 60_000 }).catch(() => undefined);
    await agentCall(node, 'sites.create', { username: account.username, domain: body.domain, docroot: current.rows[0].docroot, kind: 'php', php_version: account.php_version ?? undefined }, { timeoutMs: 60_000 });
    await tx(async (client) => {
      await client.query('UPDATE accounts SET domain = $2 WHERE id = $1', [account.id, body.domain]);
      await client.query('UPDATE domains SET name = $2 WHERE id = $1', [current.rows[0]!.id, body.domain]);
      await client.query('UPDATE dns_zones SET name = $2 WHERE account_id = $1 AND name = $3', [account.id, body.domain, current.rows[0]!.name]).catch(() => undefined);
    });
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'account.primary_domain', targetType: 'account', targetId: account.id, accountId: account.id, metadata: { from: current.rows[0].name, to: body.domain } });
    return reply.send({ ok: true, data: { domain: body.domain } });
  });
}
