import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { query } from '../db.js';
import { auth, clientIp, requireRole } from '../lib/acl.js';
import { writeAudit } from '../lib/audit.js';
import { conflict, notFound } from '../lib/errors.js';

const packageSchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(500).optional().nullable(),
  disk_mb: z.coerce.number().int().min(0).max(100_000_000),
  bandwidth_mb: z.coerce.number().int().min(0).max(1_000_000_000),
  max_domains: z.coerce.number().int().min(0).max(100000),
  max_subdomains: z.coerce.number().int().min(0).max(100000),
  max_email: z.coerce.number().int().min(0).max(100000),
  max_databases: z.coerce.number().int().min(0).max(100000),
  max_ftp: z.coerce.number().int().min(0).max(100000),
  max_cron: z.coerce.number().int().min(0).max(100000),
  max_processes: z.coerce.number().int().min(1).max(100000),
  cpu_percent: z.coerce.number().int().min(10).max(6400),
  memory_mb: z.coerce.number().int().min(128).max(1_048_576),
  io_mbps: z.coerce.number().int().min(0).max(100000),
  iops: z.coerce.number().int().min(0).max(1_000_000),
  inode_limit: z.coerce.number().int().min(0).max(1_000_000_000),
  php_versions: z.array(z.string().regex(/^\d+\.\d+$/)).min(1),
  shell_access: z.boolean().default(false),
  dedicated_ip: z.boolean().default(false),
  price_cents: z.coerce.number().int().min(0).max(100_000_000),
  is_reseller: z.boolean().default(false),
  features: z.record(z.string(), z.boolean()).default({}),
});

const DEFAULTS = {
  description: null,
  shell_access: false,
  dedicated_ip: false,
  is_reseller: false,
  features: {},
};

export async function packageRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/packages', async (req, reply) => {
    auth(req);
    const res = await query(
      `SELECT p.*, (SELECT count(*)::int FROM accounts a WHERE a.package_id = p.id AND a.status <> 'terminated') AS account_count
       FROM packages p ORDER BY p.price_cents, p.name`,
    );
    return reply.send({ ok: true, data: { items: res.rows } });
  });

  app.get<{ Params: { id: string } }>('/api/v1/packages/:id', async (req, reply) => {
    auth(req);
    const res = await query('SELECT * FROM packages WHERE id = $1', [req.params.id]);
    if (!res.rows[0]) throw notFound('Package');
    return reply.send({ ok: true, data: res.rows[0] });
  });

  app.post<{ Body: z.infer<typeof packageSchema> }>('/api/v1/packages', async (req, reply) => {
    const a = requireRole(req, 'admin');
    const body = packageSchema.parse(req.body);
    const cols = Object.keys(body);
    const params = cols.map((c) => (body as Record<string, unknown>)[c]);
    const res = await query(
      `INSERT INTO packages (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`,
      params,
    );
    await writeAudit({ actorId: a.userId, actorIp: clientIp(req), action: 'package.create', targetType: 'package', targetId: String(res.rows[0]?.id), metadata: { name: body.name } });
    return reply.code(201).send({ ok: true, data: res.rows[0] });
  });

  app.patch<{ Params: { id: string }; Body: Partial<z.infer<typeof packageSchema>> }>('/api/v1/packages/:id', async (req, reply) => {
    const a = requireRole(req, 'admin');
    const body = packageSchema.partial().parse(req.body);
    const sets: string[] = [];
    const params: unknown[] = [req.params.id];
    for (const [key, value] of Object.entries(body)) {
      if (value === undefined) continue;
      params.push(value);
      sets.push(`${key} = $${params.length}`);
    }
    if (!sets.length) return reply.send({ ok: true, data: null });
    const res = await query(`UPDATE packages SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, params);
    if (!res.rows[0]) throw notFound('Package');
    await writeAudit({ actorId: a.userId, actorIp: clientIp(req), action: 'package.update', targetType: 'package', targetId: req.params.id, metadata: body });
    return reply.send({ ok: true, data: res.rows[0] });
  });

  app.delete<{ Params: { id: string } }>('/api/v1/packages/:id', async (req, reply) => {
    const a = requireRole(req, 'admin');
    const used = await query<{ count: string }>("SELECT count(*)::text AS count FROM accounts WHERE package_id = $1 AND status <> 'terminated'", [req.params.id]);
    if (Number(used.rows[0]?.count ?? 0) > 0) throw conflict('This package is assigned to active accounts');
    const res = await query('DELETE FROM packages WHERE id = $1 RETURNING name', [req.params.id]);
    if (!res.rows[0]) throw notFound('Package');
    await writeAudit({ actorId: a.userId, actorIp: clientIp(req), action: 'package.delete', targetType: 'package', targetId: req.params.id });
    return reply.send({ ok: true, data: { deleted: true } });
  });

  app.get('/api/v1/feature-lists', async (req, reply) => {
    auth(req);
    const res = await query('SELECT * FROM feature_lists ORDER BY name');
    return reply.send({ ok: true, data: { items: res.rows } });
  });

  app.post<{ Body: { name: string; description?: string; features: Record<string, boolean> } }>('/api/v1/feature-lists', async (req, reply) => {
    const a = requireRole(req, 'admin');
    const body = z.object({ name: z.string().trim().min(2).max(80), description: z.string().max(300).optional(), features: z.record(z.string(), z.boolean()) }).parse(req.body);
    const res = await query('INSERT INTO feature_lists (name, description, features) VALUES ($1,$2,$3::jsonb) RETURNING *', [body.name, body.description ?? null, JSON.stringify(body.features)]);
    await writeAudit({ actorId: a.userId, action: 'feature_list.create', targetType: 'feature_list', targetId: String(res.rows[0]?.id) });
    return reply.code(201).send({ ok: true, data: res.rows[0] });
  });

  app.get('/api/v1/feature-lists/default', async (_req, reply) => {
    return reply.send({ ok: true, data: { ...DEFAULTS } });
  });
}
