import type { FastifyRequest } from 'fastify';
import { query } from '../db.js';
import { forbidden, notFound, unauthorized } from './errors.js';

export interface AuthContext {
  userId: string;
  role: 'admin' | 'reseller' | 'client';
  accountId: string | null;
  via: 'session' | 'token';
  scopes: string[];
  impersonating: boolean;
  impersonatedBy?: string | null;
  sessionId?: string;
}

export function auth(req: FastifyRequest): AuthContext {
  const a = (req as FastifyRequest & { auth?: AuthContext }).auth;
  if (!a) throw unauthorized();
  return a;
}

export function requireRole(req: FastifyRequest, ...roles: Array<'admin' | 'reseller' | 'client'>): AuthContext {
  const a = auth(req);
  if (!roles.includes(a.role)) throw forbidden();
  return a;
}

export interface AccountRow {
  id: string;
  username: string;
  domain: string;
  status: string;
  node_id: string;
  package_id: string | null;
  user_id: string | null;
  reseller_id: string | null;
  home_dir: string;
  ip: string | null;
  disk_used_mb: number;
  bandwidth_used_mb: number;
  inodes_used: number;
  [key: string]: unknown;
}

export function accountScopeSql(alias: string, paramIndex: number, userId: string, role: string): { sql: string; params: string[] } {
  if (role === 'admin') return { sql: 'TRUE', params: [] };
  if (role === 'reseller') {
    return { sql: `(${alias}.reseller_id = $${paramIndex} OR ${alias}.user_id = $${paramIndex})`, params: [userId] };
  }
  return {
    sql: `(${alias}.user_id = $${paramIndex} OR EXISTS (SELECT 1 FROM account_users au WHERE au.account_id = ${alias}.id AND au.user_id = $${paramIndex}))`,
    params: [userId],
  };
}

export async function assertAccountAccess(req: FastifyRequest, accountId: string): Promise<AccountRow> {
  const a = auth(req);
  if (!/^[0-9a-f-]{36}$/i.test(accountId)) throw notFound('Account');
  const scope = accountScopeSql('a', 2, a.userId, a.role);
  const res = await query<AccountRow>(`SELECT a.* FROM accounts a WHERE a.id = $1 AND ${scope.sql}`, [accountId, ...scope.params]);
  const account = res.rows[0];
  if (!account) throw notFound('Account');
  return account;
}

export async function assertNodeAccess(req: FastifyRequest, nodeId: string): Promise<void> {
  const a = auth(req);
  if (a.role !== 'admin') throw forbidden('Only administrators can manage nodes');
  const res = await query('SELECT 1 FROM nodes WHERE id = $1', [nodeId]);
  if (!res.rowCount) throw notFound('Node');
}

export async function resolveAccount(req: FastifyRequest, requested?: string | null): Promise<AccountRow> {
  const a = auth(req);
  if (requested) return assertAccountAccess(req, requested);
  if (a.accountId) {
    const own = await query<AccountRow>("SELECT * FROM accounts WHERE id = $1 AND status <> 'terminated'", [a.accountId]);
    if (own.rows[0]) return own.rows[0];
  }
  const scope = accountScopeSql('a', 1, a.userId, a.role);
  const res = await query<AccountRow>(`SELECT a.* FROM accounts a WHERE ${scope.sql} AND a.status <> 'terminated' ORDER BY a.created_at LIMIT 1`, scope.params);
  if (!res.rows[0]) throw notFound('Hosting account');
  return res.rows[0];
}

export function requireScope(req: FastifyRequest, scope: string): AuthContext {
  const a = auth(req);
  if (a.via === 'token' && !a.scopes.includes('*') && !a.scopes.includes(scope)) {
    throw forbidden(`This API token does not have the ${scope} scope`);
  }
  return a;
}

export function clientIp(req: FastifyRequest): string {
  // nginx overwrites X-Forwarded-For with the socket peer address. Prefer the
  // proxy-aware address computed by Fastify over a client-supplied header.
  return req.ip;
}

export function permissionsFor(role: 'admin' | 'reseller' | 'client'): string[] {
  const base = ['profile.read', 'profile.write', 'security.2fa', 'api_tokens.manage'];
  if (role === 'client') {
    return [...base, 'account.read', 'files.manage', 'domains.manage', 'dns.manage', 'mail.manage', 'db.manage', 'ssl.manage', 'cron.manage', 'apps.manage', 'backup.manage', 'stats.read'];
  }
  if (role === 'reseller') {
    return [...base, ...permissionsFor('client'), 'accounts.manage', 'packages.read', 'reseller.limits'];
  }
  return ['*'];
}
