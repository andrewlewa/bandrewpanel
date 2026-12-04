import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { query } from '../db.js';
import { clientIp, requireRole, requireScope, resolveAccount } from '../lib/acl.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { agentCall, getAgentNode } from '../lib/agent.js';
import { getSetting } from '../lib/settings.js';

type RepoRow = { id: string; account_id: string; name: string; path: string; remote_url: string; branch: string; deploy: boolean; node_id: string; username: string; home_dir: string };

async function repoAccess(req: Parameters<typeof resolveAccount>[0], id: string): Promise<RepoRow> {
  const res = await query<RepoRow>(
    `SELECT r.id, r.account_id, r.name, r.path, r.remote_url, r.branch, r.deploy, a.node_id, a.username, a.home_dir
     FROM git_repositories r JOIN accounts a ON a.id = r.account_id WHERE r.id = $1`,
    [id],
  );
  const row = res.rows[0];
  if (!row) throw notFound('Git repository');
  await resolveAccount(req, row.account_id);
  return row;
}

export async function developerRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { account_id?: string } }>('/api/v1/git', async (req, reply) => {
    const account = await resolveAccount(req, req.query.account_id);
    const rows = await query(
      'SELECT id, name, path, remote_url, branch, deploy, status, last_commit, last_error, last_synced_at, created_at FROM git_repositories WHERE account_id = $1 ORDER BY created_at DESC',
      [account.id],
    );
    return reply.send({ ok: true, data: { items: rows.rows } });
  });

  app.post<{ Body: { account_id?: string; name: string; remote_url: string; branch?: string; path?: string; deploy?: boolean } }>('/api/v1/git', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({
      account_id: z.string().uuid().optional(),
      name: z.string().trim().toLowerCase().min(2).max(40).regex(/^[a-z0-9_-]+$/, 'Use lowercase letters, numbers, dashes and underscores'),
      remote_url: z.string().trim().min(8).max(500),
      branch: z.string().trim().min(1).max(120).default('main'),
      path: z.string().trim().max(300).optional(),
      deploy: z.boolean().default(false),
    }).parse(req.body);
    const account = await resolveAccount(req, body.account_id);
    if (account.status !== 'active') throw badRequest('The hosting account must be active');
    const existing = await query('SELECT 1 FROM git_repositories WHERE account_id = $1 AND name = $2', [account.id, body.name]);
    if (existing.rowCount) throw badRequest('A repository with that name already exists');
    const path = body.path || `${account.home_dir}/repos/${body.name}`;
    if (!path.startsWith(`${account.home_dir}/`)) throw badRequest('Repository path must be inside the account home');
    const node = await getAgentNode(account.node_id);
    const out = await agentCall<{ commit?: string }>(node, 'git.clone', { username: account.username, remote: body.remote_url, branch: body.branch, path }, { timeoutMs: 300_000 });
    const res = await query<{ id: string }>(
      `INSERT INTO git_repositories (account_id, name, remote_url, branch, path, deploy, status, last_commit, last_synced_at)
       VALUES ($1,$2,$3,$4,$5,$6,'ready',$7,now()) RETURNING id`,
      [account.id, body.name, body.remote_url, body.branch, path, body.deploy, out.commit ?? null],
    );
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'git.clone', targetType: 'git_repository', targetId: res.rows[0]!.id, accountId: account.id, nodeId: account.node_id, metadata: { name: body.name, remote: body.remote_url, branch: body.branch } });
    return reply.code(201).send({ ok: true, data: { id: res.rows[0]!.id, path, branch: body.branch, commit: out.commit } });
  });

  app.get<{ Params: { id: string } }>('/api/v1/git/:id', async (req, reply) => {
    const repo = await repoAccess(req, req.params.id);
    const node = await getAgentNode(repo.node_id);
    const status = await agentCall<Record<string, unknown>>(node, 'git.status', { username: repo.username, path: repo.path }, { timeoutMs: 60_000 });
    return reply.send({ ok: true, data: { ...repo, ...status } });
  });

  app.post<{ Params: { id: string }; Body: { branch?: string } }>('/api/v1/git/:id/sync', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const repo = await repoAccess(req, req.params.id);
    const body = z.object({ branch: z.string().trim().max(120).optional() }).parse(req.body ?? {});
    const node = await getAgentNode(repo.node_id);
    const out = await agentCall<{ status?: string; commit?: string }>(node, 'git.sync', { username: repo.username, path: repo.path, branch: body.branch ?? repo.branch }, { timeoutMs: 300_000 });
    await query("UPDATE git_repositories SET status = 'ready', last_commit = $2, last_synced_at = now(), last_error = NULL WHERE id = $1", [repo.id, out.commit ?? null]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'git.sync', targetType: 'git_repository', targetId: repo.id, accountId: repo.account_id, nodeId: repo.node_id });
    return reply.send({ ok: true, data: out });
  });

  app.delete<{ Params: { id: string }; Querystring: { remove_files?: string } }>('/api/v1/git/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const repo = await repoAccess(req, req.params.id);
    const node = await getAgentNode(repo.node_id);
    await agentCall(node, 'git.delete', { username: repo.username, path: repo.path, keep_files: req.query.remove_files !== '1' }, { timeoutMs: 120_000 });
    await query('DELETE FROM git_repositories WHERE id = $1', [repo.id]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'git.delete', targetType: 'git_repository', targetId: repo.id, accountId: repo.account_id, nodeId: repo.node_id, metadata: { name: repo.name } });
    return reply.send({ ok: true, data: { deleted: true } });
  });

  app.post<{ Body: { account_id?: string; command: string; cwd?: string } }>('/api/v1/terminal/exec', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    requireScope(req, 'shell.exec');
    const body = z.object({ account_id: z.string().uuid().optional(), command: z.string().min(1).max(4000), cwd: z.string().max(300).optional() }).parse(req.body);
    const account = await resolveAccount(req, body.account_id);
    if (actor.role !== 'admin') {
      const pkg = await query<{ shell_access: boolean }>('SELECT shell_access FROM packages WHERE id = $1', [account.package_id]);
      if (!pkg.rows[0]?.shell_access) throw forbidden('Shell access is not enabled for this account package');
    }
    const node = await getAgentNode(account.node_id);
    const result = await agentCall<{ exit_code: number; stdout: string; stderr: string }>(node, 'system.exec', { username: account.username, command: body.command, cwd: body.cwd }, { timeoutMs: 45_000 });
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'account.exec', targetType: 'account', targetId: account.id, accountId: account.id, nodeId: account.node_id, metadata: { command: body.command.slice(0, 500), exit_code: result.exit_code } });
    return reply.send({ ok: true, data: result });
  });

  app.get<{ Querystring: { account_id?: string } }>('/api/v1/terminal', async (req, reply) => {
    const account = await resolveAccount(req, req.query.account_id);
    const pkg = await query<{ shell_access: boolean }>('SELECT shell_access FROM packages WHERE id = $1', [account.package_id]);
    const publicHost = String((await getSetting<string>('dns.public_ip').catch(() => '')) ?? '').trim();
    return reply.send({ ok: true, data: { ssh: { host: publicHost || account.ip || null, port: 22, username: account.username, home: account.home_dir }, shell_access: Boolean(pkg.rows[0]?.shell_access), note: 'SSH access depends on the node firewall and shell policy.' } });
  });
}
