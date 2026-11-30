import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { query } from '../db.js';
import { auth, clientIp } from '../lib/acl.js';
import { writeAudit } from '../lib/audit.js';
import { randomToken, sha256, passwordIssues, verifyPassword, hashPassword } from '../lib/crypto.js';
import { badRequest, notFound } from '../lib/errors.js';
import { loadUser, toUserPublic, sessionInfo } from '../lib/session.js';

const profileSchema = z.object({
  full_name: z.string().trim().max(120).optional(),
  company: z.string().trim().max(120).optional(),
  phone: z.string().trim().max(40).optional(),
  locale: z.enum(['en', 'id']).optional(),
  timezone: z.string().trim().max(64).optional(),
  theme: z.enum(['light', 'dark', 'system']).optional(),
});

export async function meRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/me', async (req, reply) => {
    const a = auth(req);
    const user = await loadUser(a.userId);
    const accounts = await query(
      `SELECT id, username, domain, status, node_id, package_id, disk_used_mb, bandwidth_used_mb FROM accounts a
       WHERE a.user_id = $1 OR EXISTS (SELECT 1 FROM account_users au WHERE au.account_id = a.id AND au.user_id = $1)
       ORDER BY a.created_at`,
      [a.userId],
    );
    return reply.send({ ok: true, data: { ...toUserPublic(user), accounts: accounts.rows } });
  });

  app.patch<{ Body: z.infer<typeof profileSchema> }>('/api/v1/me', async (req, reply) => {
    const a = auth(req);
    const body = profileSchema.parse(req.body);
    const sets: string[] = [];
    const params: unknown[] = [a.userId];
    for (const [key, value] of Object.entries(body)) {
      if (value === undefined) continue;
      params.push(value);
      sets.push(`${key} = $${params.length}`);
    }
    if (!sets.length) return reply.send({ ok: true, data: toUserPublic(await loadUser(a.userId)) });
    const res = await query(`UPDATE users SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, params);
    await writeAudit({ actorId: a.userId, actorIp: clientIp(req), action: 'profile.update', targetType: 'user', targetId: a.userId, metadata: body });
    return reply.send({ ok: true, data: toUserPublic(res.rows[0] as never) });
  });

  app.get('/api/v1/me/notifications', async (req, reply) => {
    const a = auth(req);
    const res = await query('SELECT id, severity, title, body, read_at, created_at FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50', [a.userId]);
    const unread = await query<{ count: string }>('SELECT count(*)::text AS count FROM notifications WHERE user_id = $1 AND read_at IS NULL', [a.userId]);
    return reply.send({ ok: true, data: { items: res.rows, unread: Number(unread.rows[0]?.count ?? 0) } });
  });

  app.post('/api/v1/me/notifications/read', async (req, reply) => {
    const a = auth(req);
    await query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [a.userId]);
    return reply.send({ ok: true, data: { read: true } });
  });

  app.delete<{ Params: { id: string } }>('/api/v1/me/notifications/:id', async (req, reply) => {
    const a = auth(req);
    const res = await query('DELETE FROM notifications WHERE id = $1 AND user_id = $2 RETURNING id', [req.params.id, a.userId]);
    if (!res.rowCount) throw notFound('Notification');
    return reply.send({ ok: true, data: { deleted: true } });
  });

  app.get('/api/v1/me/tokens', async (req, reply) => {
    const a = auth(req);
    const res = await query(
      'SELECT id, name, prefix, scopes, account_id, expires_at, last_used_at, created_at, revoked_at FROM api_tokens WHERE user_id = $1 ORDER BY created_at DESC',
      [a.userId],
    );
    return reply.send({ ok: true, data: { items: res.rows } });
  });

  app.post<{ Body: { name: string; scopes?: string[]; expires_in_days?: number } }>('/api/v1/me/tokens', async (req, reply) => {
    const a = auth(req);
    const body = z.object({ name: z.string().trim().min(2).max(80), scopes: z.array(z.string().max(40)).max(30).optional(), expires_in_days: z.number().int().min(1).max(3650).optional() }).parse(req.body);
    const prefix = `bpa_${randomToken(6)}`;
    const secret = randomToken(32);
    const full = `${prefix}_${secret}`;
    const expires = body.expires_in_days ? new Date(Date.now() + body.expires_in_days * 86400_000) : null;
    const res = await query(
      `INSERT INTO api_tokens (user_id, name, prefix, token_hash, scopes, account_id, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, name, prefix, scopes, expires_at, created_at`,
      [a.userId, body.name, prefix, sha256(full), body.scopes ?? ['*'], a.accountId, expires],
    );
    await writeAudit({ actorId: a.userId, actorIp: clientIp(req), action: 'api_token.create', targetType: 'api_token', targetId: String(res.rows[0]?.id), metadata: { name: body.name } });
    return reply.code(201).send({ ok: true, data: { ...res.rows[0], token: full } });
  });

  app.delete<{ Params: { id: string } }>('/api/v1/me/tokens/:id', async (req, reply) => {
    const a = auth(req);
    const res = await query('UPDATE api_tokens SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id', [req.params.id, a.userId]);
    if (!res.rowCount) throw notFound('Token');
    await writeAudit({ actorId: a.userId, actorIp: clientIp(req), action: 'api_token.revoke', targetType: 'api_token', targetId: req.params.id });
    return reply.send({ ok: true, data: { revoked: true } });
  });

  app.get('/api/v1/me/login-history', async (req, reply) => {
    const a = auth(req);
    const user = await loadUser(a.userId);
    const res = await query('SELECT ip, success, reason, user_agent, created_at FROM login_attempts WHERE email = $1 ORDER BY created_at DESC LIMIT 50', [user.email]);
    const sessions = await query('SELECT id, ip, user_agent, created_at, last_seen_at, (id = $2) AS current FROM sessions WHERE user_id = $1 AND revoked_at IS NULL ORDER BY last_seen_at DESC', [a.userId, a.sessionId ?? null]);
    return reply.send({ ok: true, data: { attempts: res.rows, sessions: sessions.rows } });
  });

  app.post<{ Body: { current_password: string; new_password: string } }>('/api/v1/me/password', async (req, reply) => {
    const a = auth(req);
    const body = z.object({ current_password: z.string().min(1).max(200), new_password: z.string().min(12).max(200) }).parse(req.body);
    const issues = passwordIssues(body.new_password);
    if (issues.length) throw badRequest('Password does not meet the policy', issues);
    const user = await loadUser(a.userId);
    if (!(await verifyPassword(user.password_hash, body.current_password))) throw badRequest('Current password is incorrect');
    await query('UPDATE users SET password_hash = $2, password_changed_at = now(), must_change_password = false WHERE id = $1', [a.userId, await hashPassword(body.new_password)]);
    await query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND id <> $2', [a.userId, a.sessionId ?? null]);
    await writeAudit({ actorId: a.userId, actorIp: clientIp(req), action: 'profile.password_change', targetType: 'user', targetId: a.userId });
    return reply.send({ ok: true, data: { changed: true } });
  });

  app.get('/api/v1/me/session-info', async (req, reply) => {
    const a = auth(req);
    const user = await loadUser(a.userId);
    return reply.send({ ok: true, data: await sessionInfo(user, '') });
  });
}
