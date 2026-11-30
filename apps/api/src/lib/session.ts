import { createHmac, randomBytes } from 'node:crypto';
import '@fastify/cookie';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { SessionInfo, UserPublic } from '@bpanel/shared';
import { query } from '../db.js';
import { env, secureCookies } from '../env.js';
import { sha256, randomToken, safeEqual, decrypt } from './crypto.js';
import { unauthorized } from './errors.js';
import { getBranding } from './settings.js';
import { permissionsFor } from './acl.js';

export const SESSION_COOKIE = 'bp_session';
export const CSRF_COOKIE = 'bp_csrf';

export interface UserRow {
  id: string;
  email: string;
  username: string;
  role: 'admin' | 'reseller' | 'client';
  status: 'active' | 'suspended' | 'locked';
  full_name: string | null;
  company: string | null;
  locale: string;
  timezone: string;
  theme: string;
  totp_enabled: boolean;
  totp_secret_enc: string | null;
  account_id: string | null;
  last_login_at: string | null;
  created_at: string;
  password_hash: string;
  must_change_password: boolean;
  failed_attempts: number;
  locked_until: string | null;
  recovery_codes: string[];
}

export function toUserPublic(u: UserRow): UserPublic {
  return {
    id: u.id,
    email: u.email,
    username: u.username,
    role: u.role,
    status: u.status,
    full_name: u.full_name,
    company: u.company,
    locale: u.locale,
    timezone: u.timezone,
    theme: u.theme,
    totp_enabled: u.totp_enabled,
    account_id: u.account_id,
    last_login_at: u.last_login_at,
    created_at: u.created_at,
  };
}

export async function sessionInfo(user: UserRow, csrf: string, impersonating = false): Promise<SessionInfo> {
  return {
    user: toUserPublic(user),
    csrf_token: csrf,
    branding: await getBranding(),
    impersonating,
    permissions: permissionsFor(user.role),
    must_change_password: user.must_change_password,
  };
}

export async function createSession(
  userId: string,
  req: FastifyRequest,
  opts: { remember?: boolean; impersonatedBy?: string | null; impersonatedAccount?: string | null } = {},
): Promise<{ token: string; csrf: string; expiresAt: Date }> {
  const token = randomToken(32);
  const csrf = randomToken(32);
  const hours = opts.remember ? 24 * 7 : 12;
  const expiresAt = new Date(Date.now() + hours * 3600_000);
  await query(
    `INSERT INTO sessions (user_id, token_hash, csrf_hash, ip, user_agent, expires_at, impersonated_by, impersonated_account)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [userId, sha256(token), sha256(csrf), req.ip, String(req.headers['user-agent'] ?? '').slice(0, 400), expiresAt, opts.impersonatedBy ?? null, opts.impersonatedAccount ?? null],
  );
  return { token, csrf, expiresAt };
}

export function setSessionCookie(reply: FastifyReply, token: string, csrf: string, expiresAt: Date, remember = false): void {
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    secure: secureCookies,
    sameSite: 'lax',
    expires: remember ? expiresAt : undefined,
  });
  reply.setCookie(CSRF_COOKIE, csrf, {
    path: '/',
    httpOnly: false,
    secure: secureCookies,
    sameSite: 'lax',
    expires: remember ? expiresAt : undefined,
  });
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
  reply.clearCookie(CSRF_COOKIE, { path: '/' });
}

export async function revokeSession(token: string): Promise<void> {
  await query('UPDATE sessions SET revoked_at = now() WHERE token_hash = $1', [sha256(token)]);
}

export async function revokeAllSessions(userId: string, exceptSessionId?: string): Promise<void> {
  await query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL AND ($2::uuid IS NULL OR id <> $2)', [userId, exceptSessionId ?? null]);
}

const CHALLENGE_TTL = 5 * 60 * 1000;

export function createChallenge(userId: string, purpose: string, extra = ''): string {
  const payload = Buffer.from(JSON.stringify({ u: userId, p: purpose, e: Date.now() + CHALLENGE_TTL, x: extra, n: randomBytes(8).toString('hex') })).toString('base64url');
  const sig = createHmac('sha256', env.SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyChallenge(token: string, purpose: string): { userId: string; extra: string } {
  const [payload, sig] = token.split('.');
  if (!payload || !sig) throw unauthorized('Invalid or expired challenge');
  const expected = createHmac('sha256', env.SESSION_SECRET).update(payload).digest('base64url');
  if (!safeEqual(sig, expected)) throw unauthorized('Invalid or expired challenge');
  let data: { u: string; p: string; e: number; x: string };
  try {
    data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw unauthorized('Invalid or expired challenge');
  }
  if (data.p !== purpose || Date.now() > data.e) throw unauthorized('Invalid or expired challenge');
  return { userId: data.u, extra: data.x };
}

export function decryptTotp(user: UserRow): string {
  if (!user.totp_secret_enc) throw unauthorized('Two-factor authentication is not configured');
  return decrypt(user.totp_secret_enc);
}

export async function loadUser(userId: string): Promise<UserRow> {
  const res = await query<UserRow>('SELECT * FROM users WHERE id = $1', [userId]);
  const user = res.rows[0];
  if (!user) throw unauthorized();
  return user;
}

/** Build absolute links for the panel (used in emails / API responses). */
export function panelUrl(path = ''): string {
  return `${env.PUBLIC_URL.replace(/\/$/, '')}${path.startsWith('/') ? path : `/${path}`}`;
}
