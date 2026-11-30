import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { query } from '../db.js';
import { clientIp, requireRole, resolveAccount } from '../lib/acl.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { encrypt, randomPassword } from '../lib/crypto.js';
import { agentCall, getAgentNode } from '../lib/agent.js';

type WpContext = {
  id: string;
  account_id: string;
  domain: string;
  path: string;
  node_id: string;
  username: string;
  docroot: string;
};

async function wpAccess(req: Parameters<typeof resolveAccount>[0], id: string): Promise<WpContext> {
  const res = await query<WpContext>(
    `SELECT w.id, w.account_id, w.domain, w.path, a.node_id, a.username,
            COALESCE(d.docroot, w.path) AS docroot
     FROM wordpress_sites w JOIN accounts a ON a.id = w.account_id
     LEFT JOIN domains d ON d.account_id = w.account_id AND d.name = w.domain
     WHERE w.id = $1`,
    [id],
  );
  const row = res.rows[0];
  if (!row) throw notFound('WordPress site');
  await resolveAccount(req, row.account_id);
  return row;
}

export async function wordpressRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { account_id?: string } }>('/api/v1/wordpress', async (req, reply) => {
    const account = await resolveAccount(req, req.query.account_id);
    const rows = await query(
      `SELECT w.*, d.docroot FROM wordpress_sites w LEFT JOIN domains d ON d.account_id = w.account_id AND d.name = w.domain
       WHERE w.account_id = $1 ORDER BY w.created_at DESC`,
      [account.id],
    );
    return reply.send({ ok: true, data: { items: rows.rows } });
  });

  app.post<{ Body: { account_id?: string; domain_id: string; title: string; admin_user: string; admin_email: string; admin_password?: string } }>('/api/v1/wordpress/install', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({
      account_id: z.string().uuid().optional(),
      domain_id: z.string().uuid(),
      title: z.string().trim().min(1).max(200),
      admin_user: z.string().trim().toLowerCase().min(3).max(32).regex(/^[a-z][a-z0-9_]*$/, 'Use lowercase letters, numbers and underscores'),
      admin_email: z.string().email().max(254),
      admin_password: z.string().min(12).max(128).optional(),
    }).parse(req.body);
    const account = await resolveAccount(req, body.account_id);
    if (account.status !== 'active') throw badRequest('The hosting account must be active');
    const domainRow = await query<{ id: string; name: string; docroot: string; ssl_status: string }>(
      'SELECT id, name, docroot, ssl_status FROM domains WHERE id = $1 AND account_id = $2',
      [body.domain_id, account.id],
    );
    const domain = domainRow.rows[0];
    if (!domain) throw notFound('Domain');
    const existing = await query('SELECT 1 FROM wordpress_sites WHERE account_id = $1 AND domain = $2', [account.id, domain.name]);
    if (existing.rowCount) throw conflict('WordPress is already managed for that domain');
    const node = await getAgentNode(account.node_id);
    const caps = (await agentCall<{ capabilities?: Record<string, unknown> }>(node, 'system.health', {}, { timeoutMs: 10_000 })).capabilities ?? {};
    if (caps.mysql !== true) throw badRequest('MySQL/MariaDB is not available on the selected node');

    const suffix = Math.random().toString(36).slice(2, 8);
    const dbName = `wp_${account.username}_${suffix}`.toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 60);
    const dbPassword = randomPassword(24);
    const adminPassword = body.admin_password ?? randomPassword(20);
    let dbId: string | null = null;
    try {
      await agentCall(node, 'db.create', { engine: 'mysql', name: dbName, user: dbName, password: dbPassword }, { timeoutMs: 60_000 });
      const dbRow = await query<{ id: string }>(
        'INSERT INTO databases (account_id, name, engine, db_user, password_enc, charset) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
        [account.id, dbName, 'mysql', dbName, encrypt(dbPassword), 'utf8mb4'],
      );
      dbId = dbRow.rows[0]!.id;
      const installed = await agentCall<{ version?: string; site_url?: string }>(node, 'wp.install', {
        username: account.username,
        domain: domain.name,
        docroot: domain.docroot,
        title: body.title,
        admin_user: body.admin_user,
        admin_email: body.admin_email,
        admin_password: adminPassword,
        db_name: dbName,
        db_user: dbName,
        db_password: dbPassword,
        db_host: 'localhost',
      }, { timeoutMs: 600_000 });
      const row = await query<{ id: string }>(
        `INSERT INTO wordpress_sites (account_id, domain_id, domain, path, site_url, title, admin_user, admin_email, db_id, version, status, last_checked_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'active',now()) RETURNING id`,
        [account.id, domain.id, domain.name, domain.docroot, installed.site_url ?? `https://${domain.name}`, body.title, body.admin_user, body.admin_email, dbId, installed.version ?? null],
      );
      await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'wordpress.install', targetType: 'wordpress_site', targetId: row.rows[0]!.id, accountId: account.id, nodeId: account.node_id, metadata: { domain: domain.name, version: installed.version } });
      return reply.code(201).send({
        ok: true,
        data: {
          id: row.rows[0]!.id,
          domain: domain.name,
          site_url: installed.site_url ?? `https://${domain.name}`,
          version: installed.version,
          admin_user: body.admin_user,
          admin_password: body.admin_password ? undefined : adminPassword,
          database: { name: dbName, user: dbName, password: body.admin_password ? undefined : dbPassword, host: 'localhost' },
        },
      });
    } catch (err) {
      if (dbId) await query('DELETE FROM databases WHERE id = $1', [dbId]).catch(() => undefined);
      await agentCall(node, 'db.delete', { engine: 'mysql', name: dbName, user: dbName }, { timeoutMs: 60_000 }).catch(() => undefined);
      throw err;
    }
  });

  app.get<{ Params: { id: string } }>('/api/v1/wordpress/:id', async (req, reply) => {
    const wp = await wpAccess(req, req.params.id);
    const node = await getAgentNode(wp.node_id);
    const info = await agentCall<Record<string, unknown>>(node, 'wp.info', { username: wp.username, domain: wp.domain, docroot: wp.docroot }, { timeoutMs: 120_000 });
    const version = typeof info.version === 'string' ? info.version : null;
    await query('UPDATE wordpress_sites SET version = $2, status = $3, last_checked_at = now(), last_error = NULL WHERE id = $1', [wp.id, version, 'active']).catch(() => undefined);
    return reply.send({ ok: true, data: { ...info, site: wp } });
  });

  app.post<{ Params: { id: string }; Body: { action: string; slug?: string } }>('/api/v1/wordpress/:id/action', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const wp = await wpAccess(req, req.params.id);
    const body = z.object({
      action: z.enum(['update_core', 'update_plugins', 'update_themes', 'install_plugin', 'activate_plugin', 'deactivate_plugin', 'delete_plugin', 'install_theme', 'activate_theme', 'cache_flush', 'maintenance_on', 'maintenance_off']),
      slug: z.string().trim().max(100).optional(),
    }).parse(req.body);
    const node = await getAgentNode(wp.node_id);
    try {
      const result = await agentCall<Record<string, unknown>>(node, 'wp.action', { username: wp.username, domain: wp.domain, docroot: wp.docroot, action: body.action, slug: body.slug }, { timeoutMs: 600_000 });
      await query('UPDATE wordpress_sites SET last_error = NULL, last_checked_at = now() WHERE id = $1', [wp.id]).catch(() => undefined);
      await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: `wordpress.${body.action}`, targetType: 'wordpress_site', targetId: wp.id, accountId: wp.account_id, nodeId: wp.node_id, metadata: { slug: body.slug } });
      return reply.send({ ok: true, data: result });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'WordPress action failed';
      await query('UPDATE wordpress_sites SET last_error = $2 WHERE id = $1', [wp.id, message]).catch(() => undefined);
      throw err;
    }
  });

  app.patch<{ Params: { id: string }; Body: { auto_update: boolean } }>('/api/v1/wordpress/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const wp = await wpAccess(req, req.params.id);
    const body = z.object({ auto_update: z.boolean() }).parse(req.body);
    await query('UPDATE wordpress_sites SET auto_update = $2 WHERE id = $1', [wp.id, body.auto_update]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'wordpress.auto_update', targetType: 'wordpress_site', targetId: wp.id, accountId: wp.account_id, nodeId: wp.node_id, metadata: body });
    return reply.send({ ok: true, data: { updated: true } });
  });

  app.delete<{ Params: { id: string }; Querystring: { remove_files?: string } }>('/api/v1/wordpress/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const wp = await wpAccess(req, req.params.id);
    const node = await getAgentNode(wp.node_id);
    if (req.query.remove_files === '1') {
      await agentCall(node, 'files.delete', { username: wp.username, path: 'public_html/wp-admin', trash: true }, { timeoutMs: 60_000 }).catch(() => undefined);
    }
    const db = await query<{ name: string; db_user: string }>('SELECT d.name, d.db_user FROM databases d JOIN wordpress_sites w ON w.db_id = d.id WHERE w.id = $1', [wp.id]);
    if (db.rows[0]) {
      await agentCall(node, 'db.delete', { engine: 'mysql', name: db.rows[0].name, user: db.rows[0].db_user }, { timeoutMs: 60_000 }).catch(() => undefined);
      await query('DELETE FROM databases WHERE name = $1 AND account_id = $2', [db.rows[0].name, wp.account_id]).catch(() => undefined);
    }
    await query('DELETE FROM wordpress_sites WHERE id = $1', [wp.id]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'wordpress.delete', targetType: 'wordpress_site', targetId: wp.id, accountId: wp.account_id, nodeId: wp.node_id, metadata: { domain: wp.domain } });
    return reply.send({ ok: true, data: { deleted: true } });
  });
}
