import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { emailSchema, passwordSchema } from '@bpanel/shared';
import { query, tx } from '../db.js';
import { hashPassword, verifyPassword, passwordIssues, generateRecoveryCodes, sha256, verifyTotp, newTotpSecret, totpUri, encrypt, decrypt } from '../lib/crypto.js';
import { badRequest, forbidden, unauthorized, tooMany } from '../lib/errors.js';
import { writeAudit } from '../lib/audit.js';
import { clientIp } from '../lib/acl.js';
import {
  type UserRow,
  createSession,
  createChallenge,
  verifyChallenge,
  setSessionCookie,
  clearSessionCookie,
  revokeSession,
  revokeAllSessions,
  sessionInfo,
  toUserPublic,
  decryptTotp,
  loadUser,
  SESSION_COOKIE,
  CSRF_COOKIE,
} from '../lib/session.js';

const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(200),
  remember: z.boolean().optional().default(false),
});

const verifySchema = z.object({
  challenge: z.string().min(10).max(2048),
  code: z.string().trim().min(6).max(20),
});

let dummyHash: string | null = null;

async function recordAttempt(email: string, ip: string, success: boolean, reason: string | null, ua: string | undefined): Promise<void> {
  await query('INSERT INTO login_attempts (email, ip, success, reason, user_agent) VALUES ($1,$2,$3,$4,$5)', [email, ip, success, reason, (ua ?? '').slice(0, 400)]).catch(() => undefined);
}

export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Body: z.infer<typeof loginSchema> }>(
    '/api/v1/auth/login',
    {
      config: { rateLimit: { max: 12, timeWindow: '5 minutes' } },
    },
    async (req, reply) => {
      const body = loginSchema.parse(req.body);
      const ip = clientIp(req);
      const found = await query<UserRow>('SELECT * FROM users WHERE email = $1', [body.email]);
      const user = found.rows[0];

      if (user?.locked_until && new Date(user.locked_until) > new Date()) {
        await recordAttempt(body.email, ip, false, 'locked', req.headers['user-agent']);
        throw tooMany('Too many failed attempts. Try again later.');
      }

      if (!dummyHash) dummyHash = await hashPassword('bpanel-dummy-password-not-used');
      const ok = await verifyPassword(user?.password_hash ?? dummyHash, body.password);

      if (!user || !ok) {
        await recordAttempt(body.email, ip, false, 'invalid_credentials', req.headers['user-agent']);
        await writeAudit({ actorId: user?.id ?? null, actorType: 'user', actorIp: ip, action: 'auth.login_failed', targetType: 'user', targetId: user?.id ?? null, metadata: { email: body.email } });
        if (user) {
          const attempts = user.failed_attempts + 1;
          const lock = attempts >= 5 ? new Date(Date.now() + 15 * 60_000) : null;
          await query('UPDATE users SET failed_attempts = $2, locked_until = $3 WHERE id = $1', [user.id, attempts, lock]);
          if (lock) {
            await query("INSERT INTO security_events (type, severity, detail) VALUES ('brute_force', 'warning', $1::jsonb)", [JSON.stringify({ email: body.email, ip })]);
          }
        }
        throw unauthorized('Incorrect email or password');
      }

      if (user.status !== 'active') throw forbidden('This account is not active. Contact your administrator.');

      await query('UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = now(), last_login_ip = $2 WHERE id = $1', [user.id, ip]);
      await recordAttempt(body.email, ip, true, null, req.headers['user-agent']);

      if (user.totp_enabled) {
        const challenge = createChallenge(user.id, '2fa', sha256(String(user.password_hash).slice(-24)));
        return reply.send({ ok: true, data: { two_factor_required: true, challenge } });
      }

      const { token, csrf, expiresAt } = await createSession(user.id, req, { remember: body.remember });
      setSessionCookie(reply, token, csrf, expiresAt, body.remember);
      await writeAudit({ actorId: user.id, actorIp: ip, action: 'auth.login', targetType: 'user', targetId: user.id, metadata: { remember: body.remember } });
      return reply.send({ ok: true, data: await sessionInfo(user, csrf) });
    },
  );

  app.post<{ Body: z.infer<typeof verifySchema> }>(
    '/api/v1/auth/2fa/verify',
    { config: { rateLimit: { max: 15, timeWindow: '5 minutes' } } },
    async (req, reply) => {
      const body = verifySchema.parse(req.body);
      const { userId, extra } = verifyChallenge(body.challenge, '2fa');
      const user = await loadUser(userId);
      if (user.status !== 'active') throw forbidden('This account is not active');
      if (sha256(String(user.password_hash).slice(-24)) !== extra) throw unauthorized('Challenge is no longer valid');

      const code = body.code.replace(/\s/g, '').toUpperCase();
      let valid = user.totp_secret_enc ? verifyTotp(decrypt(user.totp_secret_enc), code) : false;
      let usedRecovery: string | null = null;
      if (!valid) {
        const hash = sha256(code);
        if (user.recovery_codes.includes(hash)) {
          valid = true;
          usedRecovery = hash;
        }
      }
      if (!valid) {
        await recordAttempt(user.email, clientIp(req), false, 'invalid_2fa', req.headers['user-agent']);
        throw unauthorized('That verification code is not valid');
      }
      if (usedRecovery) {
        await query('UPDATE users SET recovery_codes = array_remove(recovery_codes, $2) WHERE id = $1', [user.id, usedRecovery]);
      }
      const { token, csrf, expiresAt } = await createSession(user.id, req);
      setSessionCookie(reply, token, csrf, expiresAt);
      await query('UPDATE users SET last_login_at = now(), last_login_ip = $2 WHERE id = $1', [user.id, clientIp(req)]);
      await recordAttempt(user.email, clientIp(req), true, usedRecovery ? 'recovery_code' : null, req.headers['user-agent']);
      await writeAudit({ actorId: user.id, actorIp: clientIp(req), action: 'auth.login_2fa', targetType: 'user', targetId: user.id, metadata: { recovery_code: Boolean(usedRecovery) } });
      return reply.send({ ok: true, data: await sessionInfo(user, csrf) });
    },
  );

  app.get('/api/v1/auth/session', async (req, reply) => {
    if (!req.auth) throw unauthorized();
    if (req.auth.via === 'token') {
      const u = await loadUser(req.auth.userId);
      return reply.send({ ok: true, data: await sessionInfo(u, '') });
    }
    const u = await loadUser(req.auth.userId);
    const csrf = req.cookies[CSRF_COOKIE] ?? '';
    const data = await sessionInfo(u, csrf, req.auth.impersonating);
    return reply.send({ ok: true, data: { ...data, impersonated_by: req.auth.impersonatedBy ?? null, account_id: req.auth.accountId } });
  });

  app.post('/api/v1/auth/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await revokeSession(token);
    if (req.auth) await writeAudit({ actorId: req.auth.userId, actorIp: clientIp(req), action: 'auth.logout', targetType: 'user', targetId: req.auth.userId });
    clearSessionCookie(reply);
    return reply.send({ ok: true, data: { logged_out: true } });
  });

  app.post<{ Body: { current_password: string; new_password: string } }>('/api/v1/auth/password', async (req, reply) => {
    const auth = req.auth!;
    const body = z.object({ current_password: z.string().min(1).max(200), new_password: passwordSchema }).parse(req.body);
    const issues = passwordIssues(body.new_password);
    if (issues.length) throw badRequest('Password does not meet the policy', issues);
    const user = await loadUser(auth.userId);
    if (!(await verifyPassword(user.password_hash, body.current_password))) throw badRequest('Current password is incorrect');
    if (body.current_password === body.new_password) throw badRequest('Choose a password you have not used before');
    await query('UPDATE users SET password_hash = $2, password_changed_at = now(), must_change_password = false WHERE id = $1', [user.id, await hashPassword(body.new_password)]);
    await revokeAllSessions(user.id, auth.sessionId);
    await writeAudit({ actorId: user.id, actorIp: clientIp(req), action: 'auth.password_change', targetType: 'user', targetId: user.id });
    return reply.send({ ok: true, data: { changed: true } });
  });

  app.get('/api/v1/auth/sessions', async (req, reply) => {
    const auth = req.auth!;
    const res = await query(
      `SELECT id, ip, user_agent, created_at, last_seen_at, expires_at, (id = $2) AS current
       FROM sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY last_seen_at DESC`,
      [auth.userId, auth.sessionId ?? null],
    );
    return reply.send({ ok: true, data: { items: res.rows } });
  });

  app.delete<{ Params: { id: string } }>('/api/v1/auth/sessions/:id', async (req, reply) => {
    const auth = req.auth!;
    const res = await query('UPDATE sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id', [req.params.id, auth.userId]);
    if (!res.rowCount) throw badRequest('Session not found');
    await writeAudit({ actorId: auth.userId, actorIp: clientIp(req), action: 'auth.session_revoke', targetType: 'session', targetId: req.params.id });
    return reply.send({ ok: true, data: { revoked: true } });
  });

  app.post('/api/v1/auth/sessions/logout-others', async (req, reply) => {
    const auth = req.auth!;
    await revokeAllSessions(auth.userId, auth.sessionId);
    await writeAudit({ actorId: auth.userId, actorIp: clientIp(req), action: 'auth.sessions_revoke_others', targetType: 'user', targetId: auth.userId });
    return reply.send({ ok: true, data: { revoked: true } });
  });

  app.get('/api/v1/auth/2fa', async (req, reply) => {
    const user = await loadUser(req.auth!.userId);
    return reply.send({ ok: true, data: { enabled: user.totp_enabled } });
  });

  app.post('/api/v1/auth/2fa/setup', async (req, reply) => {
    const user = await loadUser(req.auth!.userId);
    if (user.totp_enabled) throw badRequest('Two-factor authentication is already enabled');
    const secret = newTotpSecret();
    await query('UPDATE users SET totp_secret_enc = $2, totp_enabled = false WHERE id = $1', [user.id, encrypt(secret)]);
    return reply.send({ ok: true, data: { secret, uri: totpUri(secret, user.email) } });
  });

  app.post<{ Body: { code: string } }>('/api/v1/auth/2fa/enable', async (req, reply) => {
    const user = await loadUser(req.auth!.userId);
    const { code } = z.object({ code: z.string().trim().min(6).max(8) }).parse(req.body);
    if (user.totp_enabled) throw badRequest('Two-factor authentication is already enabled');
    if (!user.totp_secret_enc) throw badRequest('Start the 2FA setup first');
    if (!verifyTotp(decryptTotp(user), code)) throw badRequest('That code is not valid. Check your authenticator and try again.');
    const { plain, hashed } = generateRecoveryCodes();
    await query('UPDATE users SET totp_enabled = true, recovery_codes = $2 WHERE id = $1', [user.id, hashed]);
    await writeAudit({ actorId: user.id, actorIp: clientIp(req), action: 'auth.2fa_enabled', targetType: 'user', targetId: user.id });
    return reply.send({ ok: true, data: { enabled: true, recovery_codes: plain } });
  });

  app.post<{ Body: { password: string; code?: string } }>('/api/v1/auth/2fa/disable', async (req, reply) => {
    const body = z.object({ password: z.string().min(1).max(200), code: z.string().trim().min(6).max(20) }).parse(req.body);
    const user = await loadUser(req.auth!.userId);
    if (!(await verifyPassword(user.password_hash, body.password))) throw badRequest('Password is incorrect');
    if (!user.totp_enabled) throw badRequest('Two-factor authentication is not enabled');
    // Disabling the second factor must itself be a second-factor operation;
    // otherwise a stolen session plus the password is enough to remove it.
    const code = body.code.replace(/\s/g, '').toUpperCase();
    let valid = user.totp_secret_enc ? verifyTotp(decryptTotp(user), code) : false;
    let usedRecovery: string | null = null;
    if (!valid) {
      const hash = sha256(code);
      if (user.recovery_codes.includes(hash)) {
        valid = true;
        usedRecovery = hash;
      }
    }
    if (!valid) throw badRequest('That code is not valid');
    if (usedRecovery) {
      await query('UPDATE users SET recovery_codes = array_remove(recovery_codes, $2) WHERE id = $1', [user.id, usedRecovery]);
    }
    await query('UPDATE users SET totp_enabled = false, totp_secret_enc = NULL, recovery_codes = $2 WHERE id = $1', [user.id, []]);
    await revokeAllSessions(user.id, req.auth!.sessionId);
    await writeAudit({ actorId: user.id, actorIp: clientIp(req), action: 'auth.2fa_disabled', targetType: 'user', targetId: user.id });
    return reply.send({ ok: true, data: { enabled: false } });
  });

  app.post('/api/v1/auth/impersonation/stop', async (req, reply) => {
    const auth = req.auth!;
    if (!auth.impersonatedBy) throw badRequest('You are not impersonating an account');
    const adminId = auth.impersonatedBy;
    const token = req.cookies[SESSION_COOKIE];
    if (token) await revokeSession(token);
    const admin = await loadUser(adminId);
    const { token: newToken, csrf, expiresAt } = await createSession(admin.id, req);
    setSessionCookie(reply, newToken, csrf, expiresAt);
    await writeAudit({ actorId: admin.id, actorIp: clientIp(req), action: 'account.impersonation_stop', targetType: 'account', targetId: auth.accountId ?? null });
    return reply.send({ ok: true, data: await sessionInfo(admin, csrf) });
  });
}
