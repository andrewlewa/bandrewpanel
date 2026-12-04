import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { query } from '../db.js';
import { clientIp, requireRole, resolveAccount } from '../lib/acl.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { encrypt } from '../lib/crypto.js';
import { agentCall, getAgentNode } from '../lib/agent.js';
import { getSetting } from '../lib/settings.js';

export async function ftpRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { account_id?: string } }>('/api/v1/ftp', async (req, reply) => {
    const account = await resolveAccount(req, req.query.account_id);
    const res = await query('SELECT id, username, home_dir, quota_mb, status, created_at FROM ftp_accounts WHERE account_id = $1 ORDER BY created_at DESC', [account.id]);
    const node = await getAgentNode(account.node_id);
    let ftpAvailable = false;
    try {
      const health = (await agentCall(node, 'system.health', {}, { timeoutMs: 8_000 })) as { capabilities?: Record<string, unknown> };
      ftpAvailable = health.capabilities?.vsftpd === true;
    } catch {
      ftpAvailable = false;
    }
    const publicHost = String((await getSetting<string>('dns.public_ip').catch(() => '')) ?? '').trim();
    return reply.send({
      ok: true,
      data: {
        items: res.rows,
        ftp_available: ftpAvailable,
        sftp: { host: publicHost || String(account.ip ?? ''), port: 22, username: account.username, home: account.home_dir },
      },
    });
  });

  app.post<{ Body: { account_id?: string; suffix: string; password: string; directory?: string } }>('/api/v1/ftp', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({
      account_id: z.string().uuid().optional(),
      suffix: z.string().trim().toLowerCase().min(1).max(12).regex(/^[a-z0-9]+$/, 'Use lowercase letters and numbers'),
      password: z.string().min(10).max(200),
      directory: z.string().trim().max(200).default(''),
    }).parse(req.body);
    const account = await resolveAccount(req, body.account_id);
    const username = `${account.username}_${body.suffix}`.slice(0, 32);
    const existing = await query('SELECT 1 FROM ftp_accounts WHERE username = $1', [username]);
    if (existing.rowCount) throw conflict('That FTP username already exists');
    if (body.directory.includes('..') || body.directory.startsWith('/')) throw badRequest('Directory must be relative to the account home');
    const home = `${account.home_dir}${body.directory ? `/${body.directory.replace(/^\/+|\/+$/g, '')}` : ''}`;
    const node = await getAgentNode(account.node_id);
    await agentCall(node, 'ftp.account.create', { username, password: body.password, home, quota_mb: 0, owner: account.username }, { timeoutMs: 60_000 });
    const res = await query<{ id: string }>('INSERT INTO ftp_accounts (account_id, username, home_dir, password_enc, quota_mb) VALUES ($1,$2,$3,$4,0) RETURNING id', [account.id, username, home, encrypt(body.password)]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'ftp.create', targetType: 'ftp_account', targetId: String(res.rows[0]?.id), accountId: account.id, nodeId: account.node_id, metadata: { username } });
    return reply.code(201).send({ ok: true, data: { id: res.rows[0]?.id, username, home } });
  });

  app.patch<{ Params: { id: string }; Body: { password: string } }>('/api/v1/ftp/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const rec = await query<{ id: string; account_id: string; node_id: string; username: string; home_dir: string }>(
      'SELECT f.id, f.account_id, a.node_id, f.username, f.home_dir FROM ftp_accounts f JOIN accounts a ON a.id = f.account_id WHERE f.id = $1',
      [req.params.id],
    );
    const ftp = rec.rows[0];
    if (!ftp) throw notFound('FTP account');
    await resolveAccount(req, ftp.account_id);
    const body = z.object({ password: z.string().min(10).max(200) }).parse(req.body);
    const node = await getAgentNode(ftp.node_id);
    await agentCall(node, 'ftp.account.create', { username: ftp.username, password: body.password, home: ftp.home_dir, quota_mb: 0, owner: ftp.username.split('_')[0] }, { timeoutMs: 60_000 });
    await query('UPDATE ftp_accounts SET password_enc = $2 WHERE id = $1', [ftp.id, encrypt(body.password)]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'ftp.password', targetType: 'ftp_account', targetId: ftp.id, accountId: ftp.account_id, nodeId: ftp.node_id });
    return reply.send({ ok: true, data: { updated: true } });
  });

  app.delete<{ Params: { id: string } }>('/api/v1/ftp/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const rec = await query<{ id: string; account_id: string; node_id: string; username: string }>(
      'SELECT f.id, f.account_id, a.node_id, f.username FROM ftp_accounts f JOIN accounts a ON a.id = f.account_id WHERE f.id = $1',
      [req.params.id],
    );
    const ftp = rec.rows[0];
    if (!ftp) throw notFound('FTP account');
    await resolveAccount(req, ftp.account_id);
    const node = await getAgentNode(ftp.node_id);
    await agentCall(node, 'ftp.account.delete', { username: ftp.username }, { timeoutMs: 30_000 });
    await query('DELETE FROM ftp_accounts WHERE id = $1', [ftp.id]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'ftp.delete', targetType: 'ftp_account', targetId: ftp.id, accountId: ftp.account_id, nodeId: ftp.node_id });
    return reply.send({ ok: true, data: { deleted: true } });
  });
}
