import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { query } from '../db.js';
import { auth, clientIp, requireRole, resolveAccount } from '../lib/acl.js';
import { writeAudit } from '../lib/audit.js';
import { notFound, badRequest } from '../lib/errors.js';
import { encrypt, decrypt } from '../lib/crypto.js';
import { agentCall, getAgentNode } from '../lib/agent.js';

export async function backupRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { account_id?: string; all?: string } }>('/api/v1/backups', async (req, reply) => {
    const actor = auth(req);
    if (actor.role === 'admin' && (req.query.all === '1' || !req.query.account_id)) {
      const res = await query(
        `SELECT b.*, a.username, a.domain FROM backups b LEFT JOIN accounts a ON a.id = b.account_id ORDER BY b.created_at DESC LIMIT 100`,
      );
      return reply.send({ ok: true, data: { items: res.rows } });
    }
    const account = await resolveAccount(req, req.query.account_id);
    const res = await query('SELECT * FROM backups WHERE account_id = $1 ORDER BY created_at DESC LIMIT 100', [account.id]);
    const schedules = await query('SELECT * FROM backup_schedules WHERE account_id = $1', [account.id]);
    return reply.send({ ok: true, data: { items: res.rows, schedules: schedules.rows } });
  });

  app.post<{ Body: { account_id?: string; kind?: 'full' | 'files' } }>('/api/v1/backups', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({ account_id: z.string().uuid().optional(), kind: z.enum(['full', 'files']).default('full') }).parse(req.body ?? {});
    const account = await resolveAccount(req, body.account_id);
    const node = await getAgentNode(account.node_id);
    const row = await query<{ id: string }>(
      `INSERT INTO backups (account_id, node_id, kind, destination, status, started_at, created_by)
       VALUES ($1,$2,$3,'local','running',now(),$4) RETURNING id`,
      [account.id, account.node_id, body.kind, actor.userId],
    );
    const backupId = row.rows[0]!.id;
    try {
      const result = await agentCall<{ path: string; size_bytes: number; sha256: string }>(node, 'backup.create', { username: account.username, kind: body.kind }, { timeoutMs: 900_000 });
      await query(
        `UPDATE backups SET status = 'completed', path = $2, size_mb = $3, checksum = $4, finished_at = now(), expires_at = now() + interval '14 days' WHERE id = $1`,
        [backupId, result.path, Math.round(result.size_bytes / 1024 / 1024), result.sha256],
      );
      await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'backup.create', targetType: 'backup', targetId: backupId, accountId: account.id, nodeId: account.node_id, metadata: { kind: body.kind, size: result.size_bytes } });
      return reply.code(201).send({ ok: true, data: { id: backupId, ...result } });
    } catch (err) {
      await query("UPDATE backups SET status = 'failed', error = $2, finished_at = now() WHERE id = $1", [backupId, err instanceof Error ? err.message : 'Backup failed']);
      throw err;
    }
  });

  app.post<{ Params: { id: string } }>('/api/v1/backups/:id/restore', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const rec = await query<{ id: string; account_id: string; node_id: string; path: string | null; username: string; status: string }>(
      'SELECT b.id, b.account_id, b.node_id, b.path, b.status, a.username FROM backups b JOIN accounts a ON a.id = b.account_id WHERE b.id = $1',
      [req.params.id],
    );
    const backup = rec.rows[0];
    if (!backup) throw notFound('Backup');
    if (!backup.path) throw notFound('Backup archive');
    await resolveAccount(req, backup.account_id);
    const node = await getAgentNode(backup.node_id);
    await query("UPDATE backups SET status = 'restoring' WHERE id = $1", [backup.id]);
    try {
      await agentCall(node, 'backup.restore', { username: backup.username, path: backup.path }, { timeoutMs: 900_000 });
      await query("UPDATE backups SET status = 'completed' WHERE id = $1", [backup.id]);
      await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'backup.restore', targetType: 'backup', targetId: backup.id, accountId: backup.account_id, nodeId: backup.node_id });
      return reply.send({ ok: true, data: { restored: true } });
    } catch (err) {
      await query("UPDATE backups SET status = 'failed', error = $2 WHERE id = $1", [backup.id, err instanceof Error ? err.message : 'Restore failed']);
      throw err;
    }
  });

  app.delete<{ Params: { id: string } }>('/api/v1/backups/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const rec = await query<{ id: string; account_id: string; node_id: string; path: string | null; username: string }>(
      'SELECT b.id, b.account_id, b.node_id, b.path, a.username FROM backups b JOIN accounts a ON a.id = b.account_id WHERE b.id = $1',
      [req.params.id],
    );
    const backup = rec.rows[0];
    if (!backup) throw notFound('Backup');
    await resolveAccount(req, backup.account_id);
    if (backup.path) {
      const node = await getAgentNode(backup.node_id);
      await agentCall(node, 'backup.delete', { username: backup.username, path: backup.path }, { timeoutMs: 30_000 }).catch(() => undefined);
    }
    await query('DELETE FROM backups WHERE id = $1', [backup.id]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'backup.delete', targetType: 'backup', targetId: backup.id, accountId: backup.account_id, nodeId: backup.node_id });
    return reply.send({ ok: true, data: { deleted: true } });
  });

  app.post<{ Body: { account_id?: string; frequency: string; hour: number; retention_days: number } }>('/api/v1/backups/schedules', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({ account_id: z.string().uuid().optional(), frequency: z.enum(['daily', 'weekly']), hour: z.coerce.number().int().min(0).max(23), retention_days: z.coerce.number().int().min(1).max(365) }).parse(req.body);
    const account = await resolveAccount(req, body.account_id);
    const existing = await query<{ id: string }>('SELECT id FROM backup_schedules WHERE account_id = $1', [account.id]);
    if (existing.rows[0]) {
      await query('UPDATE backup_schedules SET frequency = $2, hour = $3, retention_days = $4, enabled = true WHERE id = $1', [existing.rows[0].id, body.frequency, body.hour, body.retention_days]);
      return reply.send({ ok: true, data: { id: existing.rows[0].id, updated: true } });
    }
    const res = await query<{ id: string }>('INSERT INTO backup_schedules (account_id, frequency, hour, retention_days) VALUES ($1,$2,$3,$4) RETURNING id', [account.id, body.frequency, body.hour, body.retention_days]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'backup.schedule', targetType: 'backup_schedule', targetId: String(res.rows[0]?.id), accountId: account.id });
    return reply.code(201).send({ ok: true, data: { id: res.rows[0]?.id } });
  });

  app.get('/api/v1/backups/destinations', async (req, reply) => {
    requireRole(req, 'admin');
    const res = await query('SELECT id, name, kind, enabled, created_at FROM backup_destinations ORDER BY name');
    return reply.send({ ok: true, data: { items: res.rows } });
  });

  app.post<{ Body: Record<string, unknown> }>('/api/v1/backups/destinations', async (req, reply) => {
    const actor = requireRole(req, 'admin');
    const body = z.object({
      name: z.string().trim().min(2).max(80),
      kind: z.enum(['s3', 'sftp', 'ftp', 'webdav']),
      config: z.object({
        provider: z.string().max(40).optional(),
        endpoint: z.string().max(300).optional(),
        bucket: z.string().max(200).optional(),
        prefix: z.string().max(200).optional(),
        host: z.string().max(253).optional(),
        user: z.string().max(200).optional(),
        password: z.string().max(300).optional(),
        access_key: z.string().max(300).optional(),
        secret_key: z.string().max(300).optional(),
        path: z.string().max(300).optional(),
        url: z.string().max(300).optional(),
      }),
    }).parse(req.body);
    const existing = await query('SELECT 1 FROM backup_destinations WHERE name = $1', [body.name]);
    if (existing.rowCount) throw badRequest('A destination with that name already exists');
    const res = await query<{ id: string }>(
      'INSERT INTO backup_destinations (name, kind, config_enc) VALUES ($1,$2,$3) RETURNING id',
      [body.name, body.kind, encrypt(JSON.stringify(body.config))],
    );
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'backup.destination_create', targetType: 'backup_destination', targetId: res.rows[0]!.id, metadata: { name: body.name, kind: body.kind } });
    return reply.code(201).send({ ok: true, data: { id: res.rows[0]!.id } });
  });

  app.delete<{ Params: { id: string } }>('/api/v1/backups/destinations/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin');
    const res = await query('DELETE FROM backup_destinations WHERE id = $1 RETURNING id', [req.params.id]);
    if (!res.rowCount) throw notFound('Destination');
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'backup.destination_delete', targetType: 'backup_destination', targetId: req.params.id });
    return reply.send({ ok: true, data: { deleted: true } });
  });

  app.post<{ Params: { id: string }; Body: { destination_id: string } }>('/api/v1/backups/:id/upload', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({ destination_id: z.string().uuid() }).parse(req.body);
    const rec = await query<{ id: string; account_id: string; node_id: string; path: string | null }>('SELECT id, account_id, node_id, path FROM backups WHERE id = $1', [req.params.id]);
    const backup = rec.rows[0];
    if (!backup) throw notFound('Backup');
    await resolveAccount(req, backup.account_id);
    if (!backup.path) throw badRequest('Backup has no archive yet');
    const dest = await query<{ id: string; name: string; kind: string; config_enc: string; enabled: boolean }>('SELECT id, name, kind, config_enc, enabled FROM backup_destinations WHERE id = $1', [body.destination_id]);
    const destination = dest.rows[0];
    if (!destination || !destination.enabled) throw notFound('Destination');
    const node = await getAgentNode(backup.node_id);
    const config = JSON.parse(decrypt(destination.config_enc)) as Record<string, unknown>;
    const result = await agentCall<Record<string, unknown>>(node, 'backup.remote.put', { source: backup.path, kind: destination.kind, ...config }, { timeoutMs: 900_000 });
    await query('UPDATE backups SET destination = $2 WHERE id = $1', [backup.id, `remote:${destination.name}`]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'backup.upload', targetType: 'backup', targetId: backup.id, accountId: backup.account_id, nodeId: backup.node_id, metadata: { destination: destination.name } });
    return reply.send({ ok: true, data: result });
  });
}
