import type { FastifyInstance, FastifyRequest } from 'fastify';
import '@fastify/cookie';
import { query } from '../db.js';
import { sha256, safeEqual } from '../lib/crypto.js';
import { unauthorized, forbidden } from '../lib/errors.js';
import type { AuthContext } from '../lib/acl.js';
import { SESSION_COOKIE, CSRF_COOKIE } from '../lib/session.js';

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
}

const PUBLIC_PREFIXES = ['/healthz', '/api/v1/auth/login', '/api/v1/auth/2fa/verify', '/api/v1/auth/2fa/challenge', '/api/v1/public/', '/api/v1/agent/enroll', '/docs'];

function isPublic(url: string): boolean {
  const path = url.split('?')[0] ?? '';
  return PUBLIC_PREFIXES.some((p) => path === p || path.startsWith(p));
}

function isMutation(method: string): boolean {
  return !['GET', 'HEAD', 'OPTIONS'].includes(method);
}

const IDLE_DEFAULT = 120;

export async function registerAuth(app: FastifyInstance): Promise<void> {
  app.decorateRequest('auth', null);

  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/api/') && !req.url.startsWith('/healthz')) return;
    if (isPublic(req.url)) return;
    if (req.method === 'OPTIONS') return;

    const header = req.headers.authorization;
    if (header?.startsWith('Bearer bpa_')) {
      const token = header.slice('Bearer '.length).trim();
      const res = await query<{
        id: string;
        user_id: string;
        scopes: string[];
        account_id: string | null;
        role: 'admin' | 'reseller' | 'client';
        status: string;
        user_account: string | null;
        expires_at: string | null;
        revoked_at: string | null;
      }>(
        `SELECT t.id, t.user_id, t.scopes, t.account_id, u.role, u.status, u.account_id AS user_account, t.expires_at, t.revoked_at
         FROM api_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = $1`,
        [sha256(token)],
      );
      const row = res.rows[0];
      if (!row || row.revoked_at || (row.expires_at && new Date(row.expires_at) < new Date())) throw unauthorized('API token is invalid or expired');
      if (row.status !== 'active') throw forbidden('Account is not active');
      await query('UPDATE api_tokens SET last_used_at = now() WHERE id = $1', [row.id]).catch(() => undefined);
      req.auth = {
        userId: row.user_id,
        role: row.role,
        accountId: row.account_id ?? row.user_account,
        via: 'token',
        scopes: row.scopes,
        impersonating: false,
      };
      return;
    }

    const token = req.cookies[SESSION_COOKIE];
    if (!token) throw unauthorized();

    const res = await query<{
      session_id: string;
      csrf_hash: string;
      expires_at: string;
      last_seen_at: string;
      impersonated_by: string | null;
      impersonated_account: string | null;
      user_id: string;
      role: 'admin' | 'reseller' | 'client';
      status: string;
      account_id: string | null;
    }>(
      `SELECT s.id AS session_id, s.csrf_hash, s.expires_at, s.last_seen_at, s.impersonated_by, s.impersonated_account,
              u.id AS user_id, u.role, u.status, u.account_id
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.revoked_at IS NULL`,
      [sha256(token)],
    );
    const row = res.rows[0];
    if (!row) throw unauthorized('Your session has ended. Sign in again.');
    if (new Date(row.expires_at) < new Date()) throw unauthorized('Your session has expired. Sign in again.');
    const idleMinutes = Number((await query<{ value: number }>("SELECT value FROM settings WHERE key = 'security.idle_minutes'")).rows[0]?.value ?? IDLE_DEFAULT);
    if (Date.now() - new Date(row.last_seen_at).getTime() > idleMinutes * 60_000) {
      await query('UPDATE sessions SET revoked_at = now() WHERE id = $1', [row.session_id]);
      throw unauthorized('Your session timed out. Sign in again.');
    }
    if (row.status !== 'active') throw forbidden('This account is not active');
    if (Date.now() - new Date(row.last_seen_at).getTime() > 60_000) {
      await query('UPDATE sessions SET last_seen_at = now() WHERE id = $1', [row.session_id]).catch(() => undefined);
    }

    if (isMutation(req.method)) {
      const csrf = req.headers['x-csrf-token'];
      const cookieCsrf = req.cookies[CSRF_COOKIE];
      if (typeof csrf !== 'string' || typeof cookieCsrf !== 'string' || !safeEqual(csrf, cookieCsrf) || !safeEqual(sha256(csrf), row.csrf_hash)) {
        throw forbidden('CSRF validation failed. Refresh the page and try again.');
      }
    }

    req.auth = {
      userId: row.user_id,
      role: row.role,
      accountId: row.account_id,
      via: 'session',
      scopes: ['*'],
      impersonating: Boolean(row.impersonated_by),
      impersonatedBy: row.impersonated_by,
      sessionId: row.session_id,
    };
  });
}

export function sessionId(req: FastifyRequest): string | undefined {
  return req.auth?.sessionId;
}
