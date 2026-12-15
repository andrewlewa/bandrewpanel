import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { dbNameSchema } from '@bpanel/shared';
import { query } from '../db.js';
import { clientIp, requireRole, resolveAccount } from '../lib/acl.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, conflict, notFound, unprocessable } from '../lib/errors.js';
import { encrypt, decrypt, randomPassword } from '../lib/crypto.js';
import { agentCall, getAgentNode } from '../lib/agent.js';

async function databaseAccess(req: Parameters<typeof resolveAccount>[0], id: string): Promise<{ id: string; account_id: string; name: string; db_user: string; engine: string; node_id: string; password_enc: string; username: string }> {
  const res = await query<{ id: string; account_id: string; name: string; db_user: string; engine: string; node_id: string; password_enc: string; username: string }>(
    'SELECT d.id, d.account_id, d.name, d.db_user, d.engine, d.password_enc, a.node_id, a.username FROM databases d JOIN accounts a ON a.id = d.account_id WHERE d.id = $1',
    [id],
  );
  const db = res.rows[0];
  if (!db) throw notFound('Database');
  await resolveAccount(req, db.account_id);
  return db;
}

export async function databaseRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { account_id?: string } }>('/api/v1/databases', async (req, reply) => {
    const account = await resolveAccount(req, req.query.account_id);
    const res = await query('SELECT id, account_id, name, engine, db_user, charset, size_mb, created_at FROM databases WHERE account_id = $1 ORDER BY created_at DESC', [account.id]);
    const node = await getAgentNode(account.node_id);
    let engines: Record<string, unknown> = {};
    try {
      engines = (await agentCall(node, 'system.health', {}, { timeoutMs: 8_000 })) as Record<string, unknown>;
    } catch {
      engines = {};
    }
    const caps = (engines.capabilities ?? {}) as Record<string, unknown>;
    return reply.send({ ok: true, data: { items: res.rows, engines: { postgres: caps.postgresql === true, mysql: caps.mysql === true } } });
  });

  app.post<{ Body: { account_id?: string; engine: 'postgres' | 'mysql'; name: string; db_user?: string; password?: string } }>('/api/v1/databases', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({
      account_id: z.string().uuid().optional(),
      engine: z.enum(['postgres', 'mysql']),
      name: dbNameSchema.max(40),
      db_user: dbNameSchema.max(40).optional(),
      password: z.string().min(10).max(128).optional(),
    }).parse(req.body);
    const account = await resolveAccount(req, body.account_id);
    if (account.status !== 'active') throw badRequest('The hosting account must be active');
    const pkg = await query<{ max_databases: number }>('SELECT max_databases FROM packages WHERE id = $1', [account.package_id]);
    const count = await query<{ count: string }>('SELECT count(*)::text AS count FROM databases WHERE account_id = $1', [account.id]);
    if (Number(count.rows[0]?.count ?? 0) >= (pkg.rows[0]?.max_databases ?? 5)) throw unprocessable('Database limit reached for this package');

    const fullName = `${account.username}_${body.name}`.toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 63);
    const user = (body.db_user ? `${account.username}_${body.db_user}` : fullName).toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 63);
    const password = body.password ?? randomPassword(24);
    const existing = await query('SELECT 1 FROM databases WHERE name = $1 OR db_user = $2', [fullName, user]);
    if (existing.rowCount) throw conflict('That database name or user already exists');
    const node = await getAgentNode(account.node_id);
    await agentCall(node, 'db.create', { engine: body.engine, name: fullName, user, password }, { timeoutMs: 60_000 });
    const res = await query<{ id: string }>(
      'INSERT INTO databases (account_id, name, engine, db_user, password_enc) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [account.id, fullName, body.engine, user, encrypt(password)],
    );
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'database.create', targetType: 'database', targetId: String(res.rows[0]?.id), accountId: account.id, nodeId: account.node_id, metadata: { name: fullName, engine: body.engine } });
    return reply.code(201).send({ ok: true, data: { id: res.rows[0]?.id, name: fullName, user, password: body.password ? undefined : password } });
  });

  app.delete<{ Params: { id: string } }>('/api/v1/databases/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const db = await databaseAccess(req, req.params.id);
    const node = await getAgentNode(db.node_id);
    await agentCall(node, 'db.delete', { engine: db.engine, name: db.name, user: db.db_user }, { timeoutMs: 60_000 });
    await query('DELETE FROM databases WHERE id = $1', [db.id]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'database.delete', targetType: 'database', targetId: db.id, accountId: db.account_id, nodeId: db.node_id, metadata: { name: db.name } });
    return reply.send({ ok: true, data: { deleted: true } });
  });

  app.post<{ Params: { id: string }; Body: { password?: string } }>('/api/v1/databases/:id/password', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const db = await databaseAccess(req, req.params.id);
    const body = z.object({ password: z.string().min(10).max(128).optional() }).parse(req.body ?? {});
    const password = body.password ?? randomPassword(24);
    const node = await getAgentNode(db.node_id);
    await agentCall(node, 'db.password', { engine: db.engine, user: db.db_user, password }, { timeoutMs: 30_000 });
    await query('UPDATE databases SET password_enc = $2 WHERE id = $1', [db.id, encrypt(password)]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'database.password', targetType: 'database', targetId: db.id, accountId: db.account_id, nodeId: db.node_id });
    return reply.send({ ok: true, data: { changed: true, password: body.password ? undefined : password } });
  });

  app.post<{ Params: { id: string } }>('/api/v1/databases/:id/dump', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const db = await databaseAccess(req, req.params.id);
    const node = await getAgentNode(db.node_id);
    const data = await agentCall<{ path: string; size_bytes: number }>(node, 'db.dump', { engine: db.engine, name: db.name }, { timeoutMs: 300_000 });
    const row = await query<{ id: string }>(
      `INSERT INTO backups (account_id, node_id, kind, destination, status, size_mb, path, started_at, finished_at, created_by)
       VALUES ($1,$2,'database','local','completed',$3,$4,now(),now(),$5) RETURNING id`,
      [db.account_id, db.node_id, Math.round(data.size_bytes / 1024 / 1024), data.path, actor.userId],
    );
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'database.dump', targetType: 'database', targetId: db.id, accountId: db.account_id, nodeId: db.node_id });
    return reply.send({ ok: true, data: { backup_id: row.rows[0]?.id, path: data.path, size_bytes: data.size_bytes } });
  });

  app.post<{ Params: { id: string } }>('/api/v1/databases/:id/optimize', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const db = await databaseAccess(req, req.params.id);
    const node = await getAgentNode(db.node_id);
    const data = await agentCall(node, 'db.optimize', { engine: db.engine, name: db.name }, { timeoutMs: 300_000 });
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'database.optimize', targetType: 'database', targetId: db.id, accountId: db.account_id, nodeId: db.node_id });
    return reply.send({ ok: true, data });
  });

  app.post<{ Params: { id: string } }>('/api/v1/databases/:id/pma', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const db = await databaseAccess(req, req.params.id);
    if (db.engine !== 'mysql') throw unprocessable('phpMyAdmin is only available for MySQL databases');
    const node = await getAgentNode(db.node_id);
    const password = decrypt(db.password_enc);
    // The agent mints a single-use ticket that phpMyAdmin consumes exactly once.
    const res = await agentCall<{ ticket: string; url: string }>(node, 'pma.ticket', { user: db.db_user, password, db: db.name }, { timeoutMs: 15_000 });
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'database.pma.open', targetType: 'database', targetId: db.id, accountId: db.account_id, nodeId: db.node_id, metadata: { name: db.name, engine: db.engine } });
    return reply.send({ ok: true, data: { url: `${res.url}/bpanel-signon.php?t=${res.ticket}` } });
  });

  app.get<{ Params: { id: string } }>('/api/v1/databases/:id', async (req, reply) => {
    const db = await databaseAccess(req, req.params.id);
    const res = await query('SELECT id, account_id, name, engine, db_user, charset, size_mb, created_at FROM databases WHERE id = $1', [db.id]);
    return reply.send({ ok: true, data: res.rows[0] });
  });

  app.get<{ Params: { id: string } }>('/api/v1/databases/:id/users', async (req, reply) => {
    const db = await databaseAccess(req, req.params.id);
    const rows = await query(
      `SELECT g.id, g.db_user, g.privileges, g.created_at FROM database_grants g WHERE g.database_id = $1 ORDER BY g.created_at`,
      [db.id],
    );
    return reply.send({ ok: true, data: { owner: db.db_user, items: rows.rows } });
  });

  app.post<{ Params: { id: string }; Body: { suffix: string; password?: string; privileges?: 'all' | 'readwrite' | 'readonly' } }>('/api/v1/databases/:id/users', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const db = await databaseAccess(req, req.params.id);
    const body = z.object({
      suffix: z.string().trim().toLowerCase().min(2).max(20).regex(/^[a-z0-9_]+$/, 'Use lowercase letters, numbers and underscores'),
      password: z.string().min(10).max(128).optional(),
      privileges: z.enum(['all', 'readwrite', 'readonly']).default('readwrite'),
    }).parse(req.body);
    const user = `${db.username}_${body.suffix}`.slice(0, 63);
    if (user === db.db_user) throw conflict('That is the database owner; change its password instead');
    const existing = await query('SELECT 1 FROM database_grants WHERE database_id = $1 AND db_user = $2', [db.id, user]);
    if (existing.rowCount) throw conflict('That database user already exists');
    const password = body.password ?? randomPassword(24);
    const node = await getAgentNode(db.node_id);
    await agentCall(node, 'db.user.create', { engine: db.engine, database: db.name, user, password, privileges: body.privileges }, { timeoutMs: 60_000 });
    const res = await query<{ id: string }>(
      'INSERT INTO database_grants (database_id, db_user, privileges) VALUES ($1,$2,$3) RETURNING id',
      [db.id, user, [body.privileges]],
    );
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'database.user_create', targetType: 'database', targetId: db.id, accountId: db.account_id, nodeId: db.node_id, metadata: { user, privileges: body.privileges } });
    return reply.code(201).send({ ok: true, data: { id: res.rows[0]?.id, user, password: body.password ? undefined : password } });
  });

  app.delete<{ Params: { id: string; uid: string } }>('/api/v1/databases/:id/users/:uid', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const db = await databaseAccess(req, req.params.id);
    const rec = await query<{ id: string; db_user: string }>('SELECT id, db_user FROM database_grants WHERE id = $1 AND database_id = $2', [req.params.uid, db.id]);
    const grant = rec.rows[0];
    if (!grant) throw notFound('Database user');
    const node = await getAgentNode(db.node_id);
    await agentCall(node, 'db.user.delete', { engine: db.engine, user: grant.db_user }, { timeoutMs: 60_000 });
    await query('DELETE FROM database_grants WHERE id = $1', [grant.id]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'database.user_delete', targetType: 'database', targetId: db.id, accountId: db.account_id, nodeId: db.node_id, metadata: { user: grant.db_user } });
    return reply.send({ ok: true, data: { deleted: true } });
  });

  app.get<{ Params: { id: string } }>('/api/v1/databases/:id/remote', async (req, reply) => {
    const db = await databaseAccess(req, req.params.id);
    const rows = await query('SELECT id, host, created_at FROM database_remote WHERE database_id = $1 ORDER BY created_at', [db.id]);
    return reply.send({ ok: true, data: { items: rows.rows } });
  });

  app.post<{ Params: { id: string }; Body: { host: string } }>('/api/v1/databases/:id/remote', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const db = await databaseAccess(req, req.params.id);
    const body = z.object({ host: z.string().trim().min(3).max(64).regex(/^[0-9a-fA-F:.]+$/, 'Enter an IPv4 or IPv6 address') }).parse(req.body);
    const existing = await query('SELECT 1 FROM database_remote WHERE database_id = $1 AND host = $2', [db.id, body.host]);
    if (existing.rowCount) throw conflict('That host is already allowed');
    const node = await getAgentNode(db.node_id);
    await agentCall(node, 'db.remote.add', { engine: db.engine, database: db.name, user: db.db_user, host: body.host, password: decrypt(db.password_enc) }, { timeoutMs: 60_000 });
    const res = await query<{ id: string }>('INSERT INTO database_remote (database_id, host) VALUES ($1,$2) RETURNING id', [db.id, body.host]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'database.remote_add', targetType: 'database', targetId: db.id, accountId: db.account_id, nodeId: db.node_id, metadata: { host: body.host } });
    return reply.code(201).send({ ok: true, data: { id: res.rows[0]?.id, host: body.host } });
  });

  app.delete<{ Params: { id: string; rid: string } }>('/api/v1/databases/:id/remote/:rid', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const db = await databaseAccess(req, req.params.id);
    const rec = await query<{ id: string; host: string }>('SELECT id, host FROM database_remote WHERE id = $1 AND database_id = $2', [req.params.rid, db.id]);
    const rule = rec.rows[0];
    if (!rule) throw notFound('Remote host');
    const node = await getAgentNode(db.node_id);
    await agentCall(node, 'db.remote.remove', { engine: db.engine, database: db.name, user: db.db_user, host: rule.host }, { timeoutMs: 60_000 });
    await query('DELETE FROM database_remote WHERE id = $1', [rule.id]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'database.remote_remove', targetType: 'database', targetId: db.id, accountId: db.account_id, nodeId: db.node_id, metadata: { host: rule.host } });
    return reply.send({ ok: true, data: { deleted: true } });
  });
}
