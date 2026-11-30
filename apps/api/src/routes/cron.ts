import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { cronField } from '@bpanel/shared';
import { query } from '../db.js';
import { clientIp, requireRole, resolveAccount } from '../lib/acl.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, notFound, unprocessable } from '../lib/errors.js';
import { agentCall, getAgentNode } from '../lib/agent.js';

const jobSchema = z.object({
  minute: cronField.default('0'),
  hour: cronField.default('*'),
  day: cronField.default('*'),
  month: cronField.default('*'),
  weekday: cronField.default('*'),
  command: z.string().trim().min(1).max(2000),
  comment: z.string().trim().max(200).optional(),
  enabled: z.boolean().default(true),
});

async function syncJobs(accountId: string): Promise<{ synced: boolean; error?: string }> {
  const acc = await query<{ username: string; node_id: string }>('SELECT username, node_id FROM accounts WHERE id = $1', [accountId]);
  const account = acc.rows[0];
  if (!account) throw notFound('Account');
  const jobs = await query('SELECT minute, hour, day, month, weekday, command, comment, enabled FROM cron_jobs WHERE account_id = $1 ORDER BY id', [accountId]);
  try {
    const node = await getAgentNode(account.node_id);
    await agentCall(node, 'cron.sync', { username: account.username, jobs: jobs.rows }, { timeoutMs: 30_000 });
    return { synced: true };
  } catch (err) {
    return { synced: false, error: err instanceof Error ? err.message : 'Cron sync failed' };
  }
}

export async function cronRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { account_id?: string } }>('/api/v1/cron', async (req, reply) => {
    const account = await resolveAccount(req, req.query.account_id);
    const res = await query('SELECT * FROM cron_jobs WHERE account_id = $1 ORDER BY created_at DESC', [account.id]);
    const pkg = await query<{ max_cron: number }>('SELECT max_cron FROM packages WHERE id = $1', [account.package_id]);
    return reply.send({ ok: true, data: { items: res.rows, limit: pkg.rows[0]?.max_cron ?? 5 } });
  });

  app.post<{ Body: z.infer<typeof jobSchema> & { account_id?: string } }>('/api/v1/cron', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = jobSchema.extend({ account_id: z.string().uuid().optional() }).parse(req.body);
    const account = await resolveAccount(req, body.account_id);
    const pkg = await query<{ max_cron: number }>('SELECT max_cron FROM packages WHERE id = $1', [account.package_id]);
    const count = await query<{ count: string }>('SELECT count(*)::text AS count FROM cron_jobs WHERE account_id = $1', [account.id]);
    if (Number(count.rows[0]?.count ?? 0) >= (pkg.rows[0]?.max_cron ?? 5)) throw unprocessable('Cron job limit reached for this package');
    const res = await query<{ id: string }>(
      'INSERT INTO cron_jobs (account_id, minute, hour, day, month, weekday, command, comment, enabled) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id',
      [account.id, body.minute, body.hour, body.day, body.month, body.weekday, body.command, body.comment ?? null, body.enabled],
    );
    const sync = await syncJobs(account.id);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'cron.create', targetType: 'cron_job', targetId: String(res.rows[0]?.id), accountId: account.id, nodeId: account.node_id, metadata: { command: body.command } });
    return reply.code(201).send({ ok: true, data: { id: res.rows[0]?.id, sync } });
  });

  app.patch<{ Params: { id: string }; Body: Partial<z.infer<typeof jobSchema>> }>('/api/v1/cron/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const rec = await query<{ id: string; account_id: string; node_id: string }>('SELECT c.id, c.account_id, a.node_id FROM cron_jobs c JOIN accounts a ON a.id = c.account_id WHERE c.id = $1', [req.params.id]);
    const job = rec.rows[0];
    if (!job) throw notFound('Cron job');
    await resolveAccount(req, job.account_id);
    const body = jobSchema.partial().parse(req.body ?? {});
    const sets: string[] = [];
    const params: unknown[] = [job.id];
    for (const [key, value] of Object.entries(body)) {
      if (value === undefined) continue;
      params.push(value);
      sets.push(`${key} = $${params.length}`);
    }
    if (!sets.length) return reply.send({ ok: true, data: { updated: false } });
    await query(`UPDATE cron_jobs SET ${sets.join(', ')} WHERE id = $1`, params);
    const sync = await syncJobs(job.account_id);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'cron.update', targetType: 'cron_job', targetId: job.id, accountId: job.account_id, nodeId: job.node_id });
    return reply.send({ ok: true, data: { updated: true, sync } });
  });

  app.delete<{ Params: { id: string } }>('/api/v1/cron/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const rec = await query<{ id: string; account_id: string; node_id: string }>('SELECT c.id, c.account_id, a.node_id FROM cron_jobs c JOIN accounts a ON a.id = c.account_id WHERE c.id = $1', [req.params.id]);
    const job = rec.rows[0];
    if (!job) throw notFound('Cron job');
    await resolveAccount(req, job.account_id);
    await query('DELETE FROM cron_jobs WHERE id = $1', [job.id]);
    const sync = await syncJobs(job.account_id);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'cron.delete', targetType: 'cron_job', targetId: job.id, accountId: job.account_id, nodeId: job.node_id });
    return reply.send({ ok: true, data: { deleted: true, sync } });
  });

  app.post<{ Params: { id: string } }>('/api/v1/cron/:id/run', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const rec = await query<{ id: string; account_id: string; node_id: string; command: string }>('SELECT c.id, c.account_id, a.node_id, c.command FROM cron_jobs c JOIN accounts a ON a.id = c.account_id WHERE c.id = $1', [req.params.id]);
    const job = rec.rows[0];
    if (!job) throw notFound('Cron job');
    await resolveAccount(req, job.account_id);
    if (actor.role === 'client') throw badRequest('Only administrators can run a cron job immediately');
    const node = await getAgentNode(job.node_id);
    const data = await agentCall(node, 'cron.run', { username: (await query<{ username: string }>('SELECT username FROM accounts WHERE id = $1', [job.account_id])).rows[0]?.username, command: job.command }, { timeoutMs: 120_000 });
    await query('UPDATE cron_jobs SET last_run_at = now(), last_status = $2 WHERE id = $1', [job.id, 'success']);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'cron.run', targetType: 'cron_job', targetId: job.id, accountId: job.account_id, nodeId: job.node_id });
    return reply.send({ ok: true, data });
  });
}
