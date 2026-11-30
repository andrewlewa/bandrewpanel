import type { FastifyInstance } from 'fastify';
import { query, readPage, pageResult } from '../db.js';
import { auth, accountScopeSql, requireRole } from '../lib/acl.js';
import { verifyAuditChain } from '../lib/audit.js';

export async function auditRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: Record<string, string> }>('/api/v1/audit', async (req, reply) => {
    const actor = auth(req);
    if (actor.role === 'client') requireRole(req, 'admin', 'reseller');
    const page = readPage(req.query);
    const params: unknown[] = [];
    const where: string[] = [];
    if (actor.role === 'reseller') {
      const scope = accountScopeSql('a', params.length + 1, actor.userId, actor.role);
      params.push(...scope.params);
      where.push(`(l.account_id IS NULL AND l.actor_id = $1) OR ${scope.sql}`);
    }
    if (req.query.action) {
      params.push(`%${req.query.action}%`);
      where.push(`l.action ILIKE $${params.length}`);
    }
    if (req.query.account_id) {
      params.push(req.query.account_id);
      where.push(`l.account_id = $${params.length}`);
    }
    if (req.query.q) {
      params.push(`%${req.query.q}%`);
      where.push(`(l.action ILIKE $${params.length} OR u.email ILIKE $${params.length} OR l.target_id::text ILIKE $${params.length})`);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const count = await query<{ count: string }>(`SELECT count(*)::text AS count FROM audit_logs l LEFT JOIN users u ON u.id = l.actor_id ${whereSql}`, params);
    const res = await query(
      `SELECT l.id, l.actor_id, l.actor_type, l.actor_ip, l.action, l.target_type, l.target_id, l.account_id, l.node_id, l.metadata, l.hash, l.created_at,
              u.email AS actor_email, u.role AS actor_role, a.domain AS account_domain
       FROM audit_logs l LEFT JOIN users u ON u.id = l.actor_id LEFT JOIN accounts a ON a.id = l.account_id
       ${whereSql} ORDER BY l.id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, page.perPage, page.offset],
    );
    return reply.send({ ok: true, data: pageResult(res.rows, Number(count.rows[0]?.count ?? 0), page) });
  });

  app.get('/api/v1/audit/verify', async (req, reply) => {
    requireRole(req, 'admin');
    const result = await verifyAuditChain(2000);
    return reply.send({ ok: true, data: result });
  });

  app.get<{ Querystring: Record<string, string> }>('/api/v1/jobs', async (req, reply) => {
    const actor = auth(req);
    const page = readPage(req.query);
    const params: unknown[] = [];
    const where: string[] = [];
    if (actor.role !== 'admin') {
      params.push(actor.userId);
      where.push(`j.actor_id = $${params.length}`);
    }
    if (req.query.status) {
      params.push(req.query.status);
      where.push(`j.status = $${params.length}`);
    }
    if (req.query.account_id) {
      params.push(req.query.account_id);
      where.push(`j.account_id = $${params.length}`);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const count = await query<{ count: string }>(`SELECT count(*)::text AS count FROM jobs j ${whereSql}`, params);
    const res = await query(
      `SELECT j.*, a.domain, a.username, n.name AS node_name FROM jobs j LEFT JOIN accounts a ON a.id = j.account_id LEFT JOIN nodes n ON n.id = j.node_id ${whereSql} ORDER BY j.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, page.perPage, page.offset],
    );
    return reply.send({ ok: true, data: pageResult(res.rows, Number(count.rows[0]?.count ?? 0), page) });
  });
}
