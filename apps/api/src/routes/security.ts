import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { query } from '../db.js';
import { auth, clientIp, requireRole, resolveAccount } from '../lib/acl.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, notFound } from '../lib/errors.js';
import { agentCall, getAgentNode } from '../lib/agent.js';
import { getSetting } from '../lib/settings.js';

export async function securityRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/security/overview', async (req, reply) => {
    const actor = auth(req);
    const scope = actor.role === 'admin' ? { sql: 'TRUE', params: [] as string[] } : { sql: 'e.account_id = ANY($1::uuid[])', params: [] as string[] };
    if (actor.role !== 'admin') {
      const accounts = await query<{ id: string }>('SELECT id FROM accounts WHERE reseller_id = $1 OR user_id = $1', [actor.userId]);
      scope.params = accounts.rows.map((a) => a.id);
    }
    const events = await query(`SELECT e.* FROM security_events e WHERE ${scope.sql} ORDER BY e.created_at DESC LIMIT 50`, scope.params);
    const rules = actor.role === 'admin'
      ? await query('SELECT r.*, n.name AS node_name FROM ip_rules r LEFT JOIN nodes n ON n.id = r.node_id ORDER BY r.created_at DESC LIMIT 100')
      : { rows: [] as unknown[] };
    const attempts = actor.role === 'admin' ? await query('SELECT email, ip, success, reason, created_at FROM login_attempts ORDER BY created_at DESC LIMIT 100') : { rows: [] };
    const policy = {
      password_min_length: await getSetting('security.password_min_length'),
      session_hours: await getSetting('security.session_hours'),
      idle_minutes: await getSetting('security.idle_minutes'),
      max_login_attempts: await getSetting('security.max_login_attempts'),
      lockout_minutes: await getSetting('security.lockout_minutes'),
    };
    const twofa = await query<{ enabled: string; total: string }>("SELECT count(*) FILTER (WHERE totp_enabled)::text AS enabled, count(*)::text AS total FROM users WHERE role IN ('admin','reseller','client')");
    return reply.send({
      ok: true,
      data: {
        events: events.rows,
        rules: rules.rows,
        login_attempts: attempts.rows,
        policy,
        two_factor: { enabled: Number(twofa.rows[0]?.enabled ?? 0), total: Number(twofa.rows[0]?.total ?? 0) },
      },
    });
  });

  app.get<{ Querystring: { q?: string; severity?: string } }>('/api/v1/security/events', async (req, reply) => {
    requireRole(req, 'admin');
    const params: unknown[] = [];
    const where: string[] = [];
    if (req.query.severity) {
      params.push(req.query.severity);
      where.push(`severity = $${params.length}`);
    }
    const res = await query(`SELECT e.*, a.username, a.domain FROM security_events e LEFT JOIN accounts a ON a.id = e.account_id ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY e.created_at DESC LIMIT 200`, params);
    return reply.send({ ok: true, data: { items: res.rows } });
  });

  app.post<{ Params: { id: string } }>('/api/v1/security/events/:id/resolve', async (req, reply) => {
    const actor = requireRole(req, 'admin');
    const res = await query('UPDATE security_events SET resolved = true WHERE id = $1 RETURNING id', [req.params.id]);
    if (!res.rowCount) throw notFound('Security event');
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'security.event_resolve', targetType: 'security_event', targetId: req.params.id });
    return reply.send({ ok: true, data: { resolved: true } });
  });

  app.post<{ Body: { node_id?: string; ip: string; reason?: string; expires_at?: string } }>('/api/v1/security/ip-rules', async (req, reply) => {
    const actor = requireRole(req, 'admin');
    const body = z.object({ node_id: z.string().uuid().optional(), ip: z.string().trim().min(1).max(64), reason: z.string().trim().max(300).optional(), expires_at: z.string().datetime().optional() }).parse(req.body);
    let nodeId = body.node_id;
    if (!nodeId) {
      const node = await query<{ id: string }>("SELECT id FROM nodes WHERE status = 'online' ORDER BY is_default DESC LIMIT 1");
      nodeId = node.rows[0]?.id;
    }
    if (!nodeId) throw badRequest('No online node is available');
    const node = await getAgentNode(nodeId);
    await agentCall(node, 'firewall.block', { ip: body.ip }, { timeoutMs: 30_000 });
    const res = await query<{ id: string }>('INSERT INTO ip_rules (node_id, ip, action, reason, expires_at, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [nodeId, body.ip, 'block', body.reason ?? null, body.expires_at ?? null, actor.userId]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'security.ip_block', targetType: 'ip_rule', targetId: String(res.rows[0]?.id), nodeId, metadata: { ip: body.ip, reason: body.reason } });
    return reply.code(201).send({ ok: true, data: { id: res.rows[0]?.id } });
  });

  app.delete<{ Params: { id: string } }>('/api/v1/security/ip-rules/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin');
    const rec = await query<{ id: string; node_id: string; ip: string }>('SELECT id, node_id, ip FROM ip_rules WHERE id = $1', [req.params.id]);
    const rule = rec.rows[0];
    if (!rule) throw notFound('IP rule');
    const node = await getAgentNode(rule.node_id);
    await agentCall(node, 'firewall.unblock', { ip: rule.ip }, { timeoutMs: 30_000 }).catch(() => undefined);
    await query('DELETE FROM ip_rules WHERE id = $1', [rule.id]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'security.ip_unblock', targetType: 'ip_rule', targetId: rule.id, nodeId: rule.node_id, metadata: { ip: rule.ip } });
    return reply.send({ ok: true, data: { deleted: true } });
  });

  app.get<{ Querystring: { account_id?: string } }>('/api/v1/security/ssh-keys', async (req, reply) => {
    const account = await resolveAccount(req, req.query.account_id);
    const res = await query('SELECT id, username, home_dir FROM ftp_accounts WHERE account_id = $1 LIMIT 1', [account.id]);
    return reply.send({ ok: true, data: { account: { username: account.username, home: account.home_dir }, sftp_accounts: res.rows } });
  });

  app.post<{ Body: { account_id?: string; keys: string[] } }>('/api/v1/security/ssh-keys', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({ account_id: z.string().uuid().optional(), keys: z.array(z.string().max(4096)).max(30) }).parse(req.body);
    const account = await resolveAccount(req, body.account_id);
    const node = await getAgentNode(account.node_id);
    const result = await agentCall(node, 'users.ssh_keys', { username: account.username, keys: body.keys }, { timeoutMs: 30_000 });
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'security.ssh_keys', targetType: 'account', targetId: account.id, accountId: account.id, nodeId: account.node_id, metadata: { count: body.keys.length } });
    return reply.send({ ok: true, data: result });
  });

  app.post<{ Body: { subject: string; days?: number; kind?: string } }>('/api/v1/security/scan', async (req, reply) => {
    requireRole(req, 'admin');
    const body = z.object({ subject: z.string().max(200), days: z.number().int().min(0).max(365).optional(), kind: z.string().max(40).optional() }).parse(req.body);
    const node = await query<{ id: string }>("SELECT id FROM nodes WHERE status = 'online' ORDER BY is_default DESC LIMIT 1");
    if (!node.rows[0]) throw badRequest('No online node');
    const agent = await getAgentNode(node.rows[0].id);
    const result = await agentCall(agent, 'system.security.scan', { subject: body.subject }, { timeoutMs: 300_000 });
    await writeAudit({ actorId: auth(req).userId, actorIp: clientIp(req), action: 'security.scan', targetType: 'node', targetId: node.rows[0].id, metadata: { subject: body.subject } });
    return reply.send({ ok: true, data: result });
  });
}
