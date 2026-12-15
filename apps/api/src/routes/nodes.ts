import type { FastifyInstance } from 'fastify';
import { isIP } from 'node:net';
import { z } from 'zod';
import { query } from '../db.js';
import { auth, clientIp, requireRole } from '../lib/acl.js';
import { writeAudit } from '../lib/audit.js';
import { encrypt, randomToken, decrypt } from '../lib/crypto.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { probeNode, agentCall, getAgentNode, nodeBaseUrl } from '../lib/agent.js';
import { env } from '../env.js';
import { getSetting } from '../lib/settings.js';

const nodeSchema = z.object({
  name: z.string().trim().min(2).max(64).regex(/^[a-z0-9][a-z0-9-]*$/, 'Use lowercase letters, numbers and hyphens'),
  hostname: z.string().trim().min(1).max(253),
  address: z.string().trim().min(1).max(255),
  agent_port: z.coerce.number().int().min(1).max(65535).default(8443),
  scheme: z.enum(['http', 'https']).default('http'),
  roles: z.array(z.enum(['web', 'mail', 'dns', 'db', 'backup'])).min(1).default(['web']),
  is_default: z.boolean().default(false),
  max_accounts: z.coerce.number().int().min(1).max(100000).default(500),
  notes: z.string().trim().max(500).optional().nullable(),
});

function installSnippet(node: { id: string; address: string; agent_port: number }, secret: string, panelUrl: string): string {
  return `# Run on the node server as root
sudo apt-get update && sudo apt-get install -y curl
curl -fsSL ${panelUrl}/install-agent.sh | sudo bash
sudo mkdir -p /etc/bpanel
sudo tee /etc/bpanel/agent.toml >/dev/null <<'EOF'
node_id = "${node.id}"
secret = "${secret}"
bind = "0.0.0.0:${node.agent_port}"
panel_url = "${panelUrl}"
EOF
sudo chmod 600 /etc/bpanel/agent.toml
sudo systemctl enable --now bpanel-agent`;
}

export async function nodeRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/nodes', async (req, reply) => {
    const a = auth(req);
    const res = await query(
      `SELECT n.id, n.name, n.hostname, n.address, n.agent_port, n.scheme, n.status, n.roles, n.capabilities, n.version, n.os,
              n.is_default, n.max_accounts, n.last_heartbeat_at, n.metrics, n.notes, n.created_at,
              (SELECT count(*)::int FROM accounts a WHERE a.node_id = n.id AND a.status <> 'terminated') AS account_count
       FROM nodes n ORDER BY n.is_default DESC, n.name`,
    );
    if (a.role === 'client') {
      return reply.send({ ok: true, data: { items: res.rows.map((n) => ({ id: n.id, name: n.name, status: n.status, roles: n.roles })) } });
    }
    return reply.send({ ok: true, data: { items: res.rows } });
  });

  app.get<{ Params: { id: string } }>('/api/v1/nodes/:id', async (req, reply) => {
    requireRole(req, 'admin');
    const res = await query(
      `SELECT n.*, (SELECT count(*)::int FROM accounts a WHERE a.node_id = n.id AND a.status <> 'terminated') AS account_count FROM nodes n WHERE n.id = $1`,
      [req.params.id],
    );
    if (!res.rows[0]) throw notFound('Node');
    const { secret_enc, ...safe } = res.rows[0] as Record<string, unknown>;
    return reply.send({ ok: true, data: safe });
  });

  app.post<{ Body: z.infer<typeof nodeSchema> }>('/api/v1/nodes', async (req, reply) => {
    const a = requireRole(req, 'admin');
    const body = nodeSchema.parse(req.body);
    const secret = randomToken(32);
    if (body.is_default) await query('UPDATE nodes SET is_default = false');
    const res = await query(
      `INSERT INTO nodes (name, hostname, address, agent_port, scheme, secret_enc, status, roles, is_default, max_accounts, notes)
       VALUES ($1,$2,$3,$4,$5,$6,'pending',$7,$8,$9,$10) RETURNING id, name, hostname, address, agent_port, scheme, status, roles, is_default, max_accounts, notes, created_at`,
      [body.name, body.hostname, body.address, body.agent_port, body.scheme, encrypt(secret), body.roles, body.is_default, body.max_accounts, body.notes ?? null],
    );
    const node = res.rows[0]!;
    await writeAudit({ actorId: a.userId, actorIp: clientIp(req), action: 'node.create', targetType: 'node', targetId: String(node.id), nodeId: String(node.id), metadata: { name: body.name, address: body.address } });
    return reply.code(201).send({ ok: true, data: { ...node, secret, install: installSnippet(node as never, secret, env.PUBLIC_URL) } });
  });

  app.patch<{ Params: { id: string }; Body: z.infer<typeof nodeSchema> }>('/api/v1/nodes/:id', async (req, reply) => {
    const a = requireRole(req, 'admin');
    const body = nodeSchema.partial().parse(req.body);
    if (body.is_default) await query('UPDATE nodes SET is_default = false WHERE id <> $1', [req.params.id]);
    const sets: string[] = [];
    const params: unknown[] = [req.params.id];
    for (const [key, value] of Object.entries(body)) {
      if (value === undefined) continue;
      params.push(value);
      sets.push(`${key} = $${params.length}`);
    }
    if (!sets.length) throw badRequest('Nothing to update');
    const res = await query(`UPDATE nodes SET ${sets.join(', ')} WHERE id = $1 RETURNING id, name, hostname, address, agent_port, scheme, status, roles, is_default, max_accounts, notes`, params);
    if (!res.rows[0]) throw notFound('Node');
    await writeAudit({ actorId: a.userId, actorIp: clientIp(req), action: 'node.update', targetType: 'node', targetId: req.params.id, nodeId: req.params.id, metadata: body });
    return reply.send({ ok: true, data: res.rows[0] });
  });

  app.delete<{ Params: { id: string } }>('/api/v1/nodes/:id', async (req, reply) => {
    const a = requireRole(req, 'admin');
    const accounts = await query<{ count: string }>("SELECT count(*)::text AS count FROM accounts WHERE node_id = $1 AND status <> 'terminated'", [req.params.id]);
    if (Number(accounts.rows[0]?.count ?? 0) > 0) throw conflict('Move or terminate the accounts on this node first');
    const res = await query('DELETE FROM nodes WHERE id = $1 RETURNING name', [req.params.id]);
    if (!res.rows[0]) throw notFound('Node');
    await writeAudit({ actorId: a.userId, actorIp: clientIp(req), action: 'node.delete', targetType: 'node', targetId: req.params.id });
    return reply.send({ ok: true, data: { deleted: true } });
  });

  app.post<{ Params: { id: string } }>('/api/v1/nodes/:id/probe', async (req, reply) => {
    requireRole(req, 'admin');
    const result = await probeNode(req.params.id);
    return reply.send({ ok: true, data: result });
  });

  app.post<{ Params: { id: string } }>('/api/v1/nodes/:id/rotate-secret', async (req, reply) => {
    const a = requireRole(req, 'admin');
    const secret = randomToken(32);
    const res = await query('UPDATE nodes SET secret_enc = $2, status = $3 WHERE id = $1 RETURNING id, name', [req.params.id, encrypt(secret), 'pending']);
    if (!res.rows[0]) throw notFound('Node');
    await writeAudit({ actorId: a.userId, actorIp: clientIp(req), action: 'node.rotate_secret', targetType: 'node', targetId: req.params.id, nodeId: req.params.id });
    return reply.send({ ok: true, data: { secret, message: 'Update /etc/bpanel/agent.toml on the node and restart bpanel-agent.' } });
  });

  // Install phpMyAdmin on one node. Admin-only because it writes system config.
  app.post<{ Params: { id: string }; Body: { email?: string } }>('/api/v1/nodes/:id/pma', async (req, reply) => {
    const a = requireRole(req, 'admin');
    const node = await getAgentNode(req.params.id);
    // The agent has no database access, so the ACME contact is resolved here:
    // request override, then the panel's configured ACME address.
    let email = typeof req.body?.email === 'string' && req.body.email.trim() ? req.body.email.trim() : undefined;
    if (!email) {
      const configured = await getSetting<string>('ssl.acme_email').catch(() => null);
      if (configured && typeof configured === 'string' && configured.trim()) email = configured.trim();
    }
    const result = await agentCall(node, 'pma.enable', { email }, { timeoutMs: 600_000 });
    await writeAudit({ actorId: a.userId, actorIp: clientIp(req), action: 'node.pma.enable', targetType: 'node', targetId: req.params.id, nodeId: req.params.id });
    return reply.send({ ok: true, data: result });
  });

  app.get<{ Params: { id: string } }>('/api/v1/nodes/:id/pma', async (req, reply) => {
    requireRole(req, 'admin');
    const node = await getAgentNode(req.params.id);
    const result = await agentCall(node, 'pma.status', {}, { timeoutMs: 15_000 });
    return reply.send({ ok: true, data: result });
  });

  app.get<{ Params: { id: string } }>('/api/v1/nodes/:id/health', async (req, reply) => {
    requireRole(req, 'admin');
    const node = await getAgentNode(req.params.id);
    const health = await agentCall(node, 'system.health', {}, { timeoutMs: 10_000 });
    return reply.send({ ok: true, data: health });
  });

  app.get<{ Params: { id: string }; Querystring: { hours?: string } }>('/api/v1/nodes/:id/metrics', async (req, reply) => {
    requireRole(req, 'admin');
    const hours = Math.min(168, Math.max(1, Number.parseInt(req.query.hours ?? '24', 10) || 24));
    const res = await query(
      `SELECT captured_at, cpu_percent, mem_used_bytes, mem_total_bytes, disk_used_bytes, disk_total_bytes,
              net_rx_bytes, net_tx_bytes, load1, processes
       FROM resource_samples WHERE node_id = $1 AND captured_at > now() - ($2 || ' hours')::interval ORDER BY captured_at ASC`,
      [req.params.id, String(hours)],
    );
    return reply.send({ ok: true, data: { items: res.rows } });
  });

  app.get<{ Params: { id: string } }>('/api/v1/nodes/:id/services', async (req, reply) => {
    requireRole(req, 'admin');
    const node = await getAgentNode(req.params.id);
    const data = await agentCall(node, 'system.services.list', {}, { timeoutMs: 15_000 });
    return reply.send({ ok: true, data });
  });

  app.get('/api/v1/nodes/meta/agent-url', async (req, reply) => {
    requireRole(req, 'admin');
    const res = await query('SELECT id, address, agent_port, scheme FROM nodes');
    return reply.send({ ok: true, data: { items: res.rows.map((n) => ({ id: n.id, url: nodeBaseUrl(n as never) })) } });
  });

  app.post<{ Params: { id: string }; Body: { action: string; service: string } }>('/api/v1/nodes/:id/services/action', async (req, reply) => {
    const a = requireRole(req, 'admin');
    const body = z.object({ service: z.string().max(60), action: z.enum(['start', 'stop', 'restart', 'reload', 'enable', 'disable']) }).parse(req.body);
    const node = await getAgentNode(req.params.id);
    const data = await agentCall(node, 'system.services.action', body, { timeoutMs: 60_000 });
    await writeAudit({ actorId: a.userId, actorIp: clientIp(req), action: `service.${body.action}`, targetType: 'service', targetId: body.service, nodeId: req.params.id });
    return reply.send({ ok: true, data });
  });

  app.post<{ Params: { id: string } }>('/api/v1/nodes/:id/reboot', async (req, reply) => {
    const a = requireRole(req, 'admin');
    const node = await getAgentNode(req.params.id);
    const data = await agentCall(node, 'system.reboot', { confirm: 'reboot' }, { timeoutMs: 10_000 });
    await writeAudit({ actorId: a.userId, actorIp: clientIp(req), action: 'node.reboot', targetType: 'node', targetId: req.params.id, nodeId: req.params.id });
    return reply.send({ ok: true, data });
  });

  app.get<{ Params: { id: string }; Querystring: { unit?: string; file?: string; lines?: string } }>('/api/v1/nodes/:id/logs', async (req, reply) => {
    requireRole(req, 'admin');
    const node = await getAgentNode(req.params.id);
    const data = await agentCall(node, 'system.logs.tail', { unit: req.query.unit, file: req.query.file, lines: Number(req.query.lines ?? 200) }, { timeoutMs: 20_000 });
    return reply.send({ ok: true, data });
  });

  app.get<{ Params: { id: string } }>('/api/v1/nodes/:id/processes', async (req, reply) => {
    requireRole(req, 'admin');
    const node = await getAgentNode(req.params.id);
    const data = await agentCall(node, 'system.processes', { limit: 80, sort: 'cpu' }, { timeoutMs: 15_000 });
    return reply.send({ ok: true, data });
  });

  app.post<{ Params: { id: string }; Body: { pid: number; signal?: string } }>('/api/v1/nodes/:id/processes/kill', async (req, reply) => {
    const a = requireRole(req, 'admin');
    const body = z.object({ pid: z.number().int().min(1), signal: z.enum(['TERM', 'KILL', 'HUP', 'INT']).default('TERM') }).parse(req.body);
    const node = await getAgentNode(req.params.id);
    const data = await agentCall(node, 'system.kill', body, { timeoutMs: 10_000 });
    await writeAudit({ actorId: a.userId, actorIp: clientIp(req), action: 'process.kill', targetType: 'process', targetId: String(body.pid), nodeId: req.params.id, metadata: { signal: body.signal } });
    return reply.send({ ok: true, data });
  });

  app.get<{ Params: { id: string } }>('/api/v1/nodes/:id/disk', async (req, reply) => {
    requireRole(req, 'admin');
    const node = await getAgentNode(req.params.id);
    const data = await agentCall(node, 'system.disk.usage', {}, { timeoutMs: 15_000 });
    return reply.send({ ok: true, data });
  });

  // Secret is never returned in list responses; this is used by the node detail page to confirm configuration exists.
  app.get<{ Params: { id: string } }>('/api/v1/nodes/:id/secret-status', async (req, reply) => {
    requireRole(req, 'admin');
    const res = await query<{ secret_enc: string | null }>('SELECT secret_enc FROM nodes WHERE id = $1', [req.params.id]);
    if (!res.rows[0]) throw notFound('Node');
    return reply.send({ ok: true, data: { configured: Boolean(res.rows[0].secret_enc), length: res.rows[0].secret_enc ? decrypt(res.rows[0].secret_enc).length : 0 } });
  });

  app.get<{ Params: { id: string } }>('/api/v1/nodes/:id/ips', async (req, reply) => {
    requireRole(req, 'admin');
    const rows = await query(
      `SELECT i.*, a.username AS account_username FROM ip_addresses i
       LEFT JOIN accounts a ON a.id = i.assigned_account_id WHERE i.node_id = $1 ORDER BY i.address`,
      [req.params.id],
    );
    return reply.send({ ok: true, data: { items: rows.rows } });
  });

  app.post<{ Params: { id: string }; Body: { address: string; kind?: string; assigned_account_id?: string; rdns?: string } }>('/api/v1/nodes/:id/ips', async (req, reply) => {
    const actor = requireRole(req, 'admin');
    const body = z.object({
      address: z.string().trim().min(3).max(64),
      kind: z.enum(['shared', 'dedicated']).default('shared'),
      assigned_account_id: z.string().uuid().optional(),
      rdns: z.string().trim().max(253).optional(),
    }).parse(req.body);
    const family = isIP(body.address);
    if (!family) throw badRequest('Enter a valid IPv4 or IPv6 address');
    const node = await query('SELECT 1 FROM nodes WHERE id = $1', [req.params.id]);
    if (!node.rowCount) throw notFound('Node');
    const exists = await query('SELECT 1 FROM ip_addresses WHERE node_id = $1 AND address = $2', [req.params.id, body.address]);
    if (exists.rowCount) throw conflict('That IP is already registered on this node');
    const res = await query<{ id: string }>(
      'INSERT INTO ip_addresses (node_id, address, family, kind, status, assigned_account_id, rdns) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
      [req.params.id, body.address, family, body.kind, body.assigned_account_id ? 'assigned' : 'available', body.assigned_account_id ?? null, body.rdns ?? null],
    );
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'node.ip_add', targetType: 'ip_address', targetId: res.rows[0]!.id, nodeId: req.params.id, metadata: { address: body.address } });
    return reply.code(201).send({ ok: true, data: { id: res.rows[0]!.id } });
  });

  app.patch<{ Params: { id: string; ipId: string }; Body: { kind?: string; assigned_account_id?: string | null; rdns?: string | null; status?: string } }>('/api/v1/nodes/:id/ips/:ipId', async (req, reply) => {
    const actor = requireRole(req, 'admin');
    const body = z.object({
      kind: z.enum(['shared', 'dedicated']).optional(),
      assigned_account_id: z.string().uuid().nullable().optional(),
      rdns: z.string().trim().max(253).nullable().optional(),
      status: z.enum(['available', 'assigned', 'reserved']).optional(),
    }).parse(req.body ?? {});
    const res = await query<{ id: string }>(
      `UPDATE ip_addresses SET kind = COALESCE($3, kind),
         assigned_account_id = CASE WHEN $4::uuid IS NULL THEN NULL ELSE $4::uuid END,
         status = COALESCE($5, CASE WHEN $4::uuid IS NULL THEN status ELSE 'assigned' END),
         rdns = CASE WHEN $6::text IS NULL THEN rdns ELSE $6::text END
       WHERE id = $1 AND node_id = $2 RETURNING id`,
      [req.params.ipId, req.params.id, body.kind ?? null, body.assigned_account_id ?? null, body.status ?? null, body.rdns ?? null],
    );
    if (!res.rowCount) throw notFound('IP address');
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'node.ip_update', targetType: 'ip_address', targetId: req.params.ipId, nodeId: req.params.id, metadata: body });
    return reply.send({ ok: true, data: { updated: true } });
  });

  app.delete<{ Params: { id: string; ipId: string } }>('/api/v1/nodes/:id/ips/:ipId', async (req, reply) => {
    const actor = requireRole(req, 'admin');
    const res = await query('DELETE FROM ip_addresses WHERE id = $1 AND node_id = $2 RETURNING id', [req.params.ipId, req.params.id]);
    if (!res.rowCount) throw notFound('IP address');
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'node.ip_delete', targetType: 'ip_address', targetId: req.params.ipId, nodeId: req.params.id });
    return reply.send({ ok: true, data: { deleted: true } });
  });
}
