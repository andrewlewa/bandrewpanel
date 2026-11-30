import type { FastifyInstance } from 'fastify';
import { query } from '../db.js';
import { auth, requireRole, resolveAccount } from '../lib/acl.js';
import { badRequest } from '../lib/errors.js';
import { agentCall, getAgentNode } from '../lib/agent.js';

export async function monitoringRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/monitoring', async (req, reply) => {
    const actor = auth(req);
    if (actor.role === 'admin') {
      const nodes = await query('SELECT id, name, status, roles, metrics, last_heartbeat_at, version FROM nodes ORDER BY is_default DESC, name');
      const samples = await query(
        `SELECT node_id, captured_at, cpu_percent, mem_used_bytes, mem_total_bytes, disk_used_bytes, disk_total_bytes, load1
         FROM resource_samples WHERE captured_at > now() - interval '24 hours' ORDER BY captured_at`,
      );
      const accounts = await query(
        `SELECT a.id, a.username, a.domain, a.disk_used_mb, a.inodes_used, p.disk_mb, n.name AS node_name
         FROM accounts a LEFT JOIN packages p ON p.id = a.package_id LEFT JOIN nodes n ON n.id = a.node_id
         WHERE a.status = 'active' ORDER BY a.disk_used_mb DESC LIMIT 20`,
      );
      return reply.send({ ok: true, data: { nodes: nodes.rows, samples: samples.rows, accounts: accounts.rows } });
    }
    const account = await resolveAccount(req, null);
    const bandwidth = await query('SELECT day, bytes_in, bytes_out FROM bandwidth_daily WHERE account_id = $1 ORDER BY day', [account.id]);
    const node = await getAgentNode(account.node_id);
    let processes: unknown[] = [];
    try {
      const data = (await agentCall(node, 'system.processes', { limit: 200, sort: 'memory' }, { timeoutMs: 15_000 })) as { items?: Array<{ user?: string }> };
      processes = (data.items ?? []).filter((p) => p.user === account.username);
    } catch {
      processes = [];
    }
    const stats = await agentCall<{ disk_bytes: number; inodes: number; processes: number; quota: unknown }>(node, 'users.stats', { username: account.username }, { timeoutMs: 60_000 }).catch(() => ({ disk_bytes: 0, inodes: 0, processes: 0, quota: null }));
    return reply.send({ ok: true, data: { account, bandwidth: bandwidth.rows, node_processes: processes, stats } });
  });

  app.get<{ Params: { id: string } }>('/api/v1/monitoring/accounts/:id', async (req, reply) => {
    const account = await resolveAccount(req, req.params.id);
    const node = await getAgentNode(account.node_id);
    const [stats, disk, bandwidth] = await Promise.all([
      agentCall<{ disk_bytes: number; inodes: number; processes: number; lastlog: string; quota: unknown }>(node, 'users.stats', { username: account.username }, { timeoutMs: 60_000 }),
      agentCall(node, 'system.disk.usage', { username: account.username }, { timeoutMs: 60_000 }).catch(() => null),
      query('SELECT day, bytes_in, bytes_out FROM bandwidth_daily WHERE account_id = $1 ORDER BY day', [account.id]),
    ]);
    return reply.send({ ok: true, data: { stats, disk, bandwidth: bandwidth.rows } });
  });

  app.get<{ Querystring: { node_id: string; file?: string; lines?: string } }>('/api/v1/monitoring/logs', async (req, reply) => {
    requireRole(req, 'admin');
    if (!req.query.node_id) throw badRequest('node_id is required');
    const node = await getAgentNode(req.query.node_id);
    const data = await agentCall(node, 'system.logs.tail', { file: req.query.file ?? '/var/log/nginx/error.log', lines: Number(req.query.lines ?? 200) }, { timeoutMs: 20_000 });
    return reply.send({ ok: true, data });
  });

  app.get<{ Querystring: { node_id: string; sort?: string } }>('/api/v1/monitoring/processes', async (req, reply) => {
    requireRole(req, 'admin');
    if (!req.query.node_id) throw badRequest('node_id is required');
    const node = await getAgentNode(req.query.node_id);
    const data = await agentCall(node, 'system.processes', { limit: 100, sort: req.query.sort ?? 'cpu' }, { timeoutMs: 15_000 });
    return reply.send({ ok: true, data });
  });
}
