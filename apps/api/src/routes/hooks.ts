import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { query } from '../db.js';
import { clientIp, requireRole } from '../lib/acl.js';
import { writeAudit } from '../lib/audit.js';
import { encrypt } from '../lib/crypto.js';
import { badRequest, notFound } from '../lib/errors.js';

const hookSchema = z.object({
  name: z.string().trim().min(2).max(80),
  event: z.string().trim().regex(/^[a-z][a-z0-9_.-]{2,80}$/, 'Use an audit action name such as account.create'),
  url: z.string().url().max(2000).refine((v) => v.startsWith('https://') || v.startsWith('http://'), 'Use an HTTP or HTTPS URL'),
  secret: z.string().max(200).optional(),
  enabled: z.boolean().default(true),
});

function publicHook(row: Record<string, unknown>) {
  return { ...row, secret_enc: undefined, has_secret: Boolean(row.secret_enc) };
}

export async function hookRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/hooks', async (req, reply) => {
    requireRole(req, 'admin');
    const res = await query('SELECT id, name, event, url, secret_enc, enabled, last_status, last_error, last_fired_at, created_at FROM api_hooks ORDER BY created_at DESC');
    return reply.send({ ok: true, data: { items: res.rows.map(publicHook) } });
  });

  app.post<{ Body: z.infer<typeof hookSchema> }>('/api/v1/hooks', async (req, reply) => {
    const actor = requireRole(req, 'admin');
    const body = hookSchema.parse(req.body);
    if (body.event.startsWith('auth.')) throw badRequest('Authentication events cannot be sent to webhooks');
    const res = await query<{ id: string }>(
      'INSERT INTO api_hooks (name, event, url, secret_enc, enabled, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
      [body.name, body.event, body.url, body.secret ? encrypt(body.secret) : null, body.enabled, actor.userId],
    );
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'hook.create', targetType: 'api_hook', targetId: res.rows[0]!.id, metadata: { name: body.name, event: body.event } });
    return reply.code(201).send({ ok: true, data: { id: res.rows[0]!.id } });
  });

  app.patch<{ Params: { id: string }; Body: { name?: string; event?: string; url?: string; secret?: string; enabled?: boolean } }>('/api/v1/hooks/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin');
    const body = z.object({
      name: z.string().trim().min(2).max(80).optional(),
      event: z.string().trim().regex(/^[a-z][a-z0-9_.-]{2,80}$/).optional(),
      url: z.string().url().max(2000).optional(),
      secret: z.string().max(200).optional(),
      enabled: z.boolean().optional(),
    }).parse(req.body ?? {});
    const res = await query<{ id: string }>(
      `UPDATE api_hooks SET name = COALESCE($2,name), event = COALESCE($3,event), url = COALESCE($4,url),
         secret_enc = CASE WHEN $5::text IS NULL THEN secret_enc ELSE $5 END,
         enabled = COALESCE($6,enabled) WHERE id = $1 RETURNING id`,
      [req.params.id, body.name ?? null, body.event ?? null, body.url ?? null, body.secret ? encrypt(body.secret) : null, body.enabled ?? null],
    );
    if (!res.rowCount) throw notFound('Webhook');
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'hook.update', targetType: 'api_hook', targetId: req.params.id, metadata: { keys: Object.keys(body) } });
    return reply.send({ ok: true, data: { updated: true } });
  });

  app.delete<{ Params: { id: string } }>('/api/v1/hooks/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin');
    const res = await query('DELETE FROM api_hooks WHERE id = $1 RETURNING id', [req.params.id]);
    if (!res.rowCount) throw notFound('Webhook');
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'hook.delete', targetType: 'api_hook', targetId: req.params.id });
    return reply.send({ ok: true, data: { deleted: true } });
  });
}
