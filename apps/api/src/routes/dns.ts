import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { domainSchema, dnsRecordInput } from '@bpanel/shared';
import { Resolver } from 'node:dns/promises';
import { query } from '../db.js';
import { auth, clientIp, requireRole, resolveAccount } from '../lib/acl.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, notFound } from '../lib/errors.js';
import { syncZone } from '../lib/provision.js';
import { agentCall, getAgentNode } from '../lib/agent.js';
import { getSetting } from '../lib/settings.js';

async function zoneFor(req: Parameters<typeof resolveAccount>[0], zoneId: string): Promise<{ id: string; name: string; account_id: string | null; ttl: number }> {
  const res = await query<{ id: string; name: string; account_id: string | null; ttl: number }>('SELECT id, name, account_id, ttl FROM dns_zones WHERE id = $1', [zoneId]);
  const zone = res.rows[0];
  if (!zone) throw notFound('DNS zone');
  if (zone.account_id) await resolveAccount(req, zone.account_id);
  else requireRole(req, 'admin');
  return zone;
}

async function trySync(zoneId: string): Promise<{ synced: boolean; error?: string }> {
  try {
    await syncZone(zoneId);
    return { synced: true };
  } catch (err) {
    return { synced: false, error: err instanceof Error ? err.message : 'Zone sync failed' };
  }
}

export async function dnsRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { account_id?: string; all?: string } }>('/api/v1/dns/zones', async (req, reply) => {
    const actor = auth(req);
    if (req.query.account_id) {
      const account = await resolveAccount(req, req.query.account_id);
      const res = await query('SELECT z.*, a.username AS account_username FROM dns_zones z JOIN accounts a ON a.id = z.account_id WHERE z.account_id = $1 ORDER BY z.name', [account.id]);
      return reply.send({ ok: true, data: { items: res.rows } });
    }
    if (actor.role === 'admin') {
      const res = await query('SELECT z.*, a.username AS account_username FROM dns_zones z LEFT JOIN accounts a ON a.id = z.account_id ORDER BY z.name');
      return reply.send({ ok: true, data: { items: res.rows } });
    }
    const account = await resolveAccount(req, null);
    const res = await query('SELECT z.*, a.username AS account_username FROM dns_zones z JOIN accounts a ON a.id = z.account_id WHERE z.account_id = $1 ORDER BY z.name', [account.id]);
    return reply.send({ ok: true, data: { items: res.rows } });
  });

  app.patch<{ Params: { id: string }; Body: { enabled: boolean } }>('/api/v1/dns/zones/:id/dnssec', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const zone = await zoneFor(req, req.params.id);
    const body = z.object({ enabled: z.boolean() }).parse(req.body);
    const nodeRow = await query<{ node_id: string | null }>(
      `SELECT COALESCE(a.node_id, (SELECT id FROM nodes WHERE 'dns' = ANY(roles) AND status = 'online' ORDER BY is_default DESC LIMIT 1)) AS node_id
       FROM dns_zones z LEFT JOIN accounts a ON a.id = z.account_id WHERE z.id = $1`,
      [zone.id],
    );
    const nodeId = nodeRow.rows[0]?.node_id;
    if (!nodeId) throw badRequest('No DNS node is available');
    const node = await getAgentNode(nodeId);
    await agentCall(node, 'dns.dnssec', { name: zone.name, enabled: body.enabled }, { timeoutMs: 60_000 });
    await query('UPDATE dns_zones SET dnssec_enabled = $2 WHERE id = $1', [zone.id, body.enabled]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: body.enabled ? 'dns.dnssec_enable' : 'dns.dnssec_disable', targetType: 'dns_zone', targetId: zone.id, accountId: zone.account_id, nodeId, metadata: { zone: zone.name } });
    return reply.send({ ok: true, data: { dnssec_enabled: body.enabled } });
  });

  app.get<{ Params: { id: string } }>('/api/v1/dns/zones/:id', async (req, reply) => {
    const zone = await zoneFor(req, req.params.id);
    const full = await query('SELECT * FROM dns_zones WHERE id = $1', [zone.id]);
    const records = await query('SELECT * FROM dns_records WHERE zone_id = $1 ORDER BY type, name, id', [zone.id]);
    return reply.send({ ok: true, data: { ...full.rows[0], records: records.rows } });
  });

  app.post<{ Body: { account_id?: string; name: string; ttl?: number } }>('/api/v1/dns/zones', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({ account_id: z.string().uuid().optional(), name: domainSchema, ttl: z.coerce.number().int().min(60).max(604800).default(14400) }).parse(req.body);
    let accountId: string | null = null;
    if (body.account_id) {
      const account = await resolveAccount(req, body.account_id);
      accountId = account.id;
    } else if (actor.role !== 'admin') {
      const account = await resolveAccount(req, null);
      accountId = account.id;
    }
    const exists = await query('SELECT 1 FROM dns_zones WHERE name = $1', [body.name]);
    if (exists.rowCount) throw badRequest('A zone for that domain already exists');
    const res = await query<{ id: string }>('INSERT INTO dns_zones (account_id, name, ttl) VALUES ($1,$2,$3) RETURNING id', [accountId, body.name, body.ttl]);
    const zoneId = res.rows[0]!.id;
    const node = await query<{ address: string }>('SELECT n.address FROM nodes n ORDER BY n.is_default DESC LIMIT 1');
    const address = String((await getSetting<string>('dns.public_ip').catch(() => '')) ?? '').trim() || node.rows[0]?.address || '127.0.0.1';
    for (const [name, type, content, priority] of [
      ['@', 'A', address, null],
      ['www', 'A', address, null],
      ['@', 'MX', `mail.${body.name}`, 10],
      ['mail', 'A', address, null],
      ['@', 'TXT', 'v=spf1 a mx ~all', null],
      ['_dmarc', 'TXT', `v=DMARC1; p=none; rua=mailto:postmaster@${body.name}`, null],
    ] as Array<[string, string, string, number | null]>) {
      await query('INSERT INTO dns_records (zone_id, name, type, content, priority) VALUES ($1,$2,$3,$4,$5)', [zoneId, name, type, content, priority]);
    }
    const sync = await trySync(zoneId);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'dns.zone_create', targetType: 'dns_zone', targetId: zoneId, accountId, metadata: { name: body.name } });
    return reply.code(201).send({ ok: true, data: { id: zoneId, name: body.name, sync } });
  });

  app.delete<{ Params: { id: string } }>('/api/v1/dns/zones/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const zone = await zoneFor(req, req.params.id);
    if (zone.account_id) {
      const primary = await query('SELECT 1 FROM domains WHERE account_id = $1 AND name = $2', [zone.account_id, zone.name]);
      if (primary.rowCount) throw badRequest('Remove the domain before deleting its DNS zone');
    }
    const nodeRow = await query<{ node_id: string }>(
      'SELECT a.node_id FROM dns_zones z JOIN accounts a ON a.id = z.account_id WHERE z.id = $1',
      [zone.id],
    );
    if (nodeRow.rows[0]) {
      const { agentCall, getAgentNode } = await import('../lib/agent.js');
      const node = await getAgentNode(nodeRow.rows[0].node_id);
      await agentCall(node, 'dns.zone.delete', { name: zone.name }, { timeoutMs: 30_000 }).catch(() => undefined);
    }
    await query('DELETE FROM dns_zones WHERE id = $1', [zone.id]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'dns.zone_delete', targetType: 'dns_zone', targetId: zone.id, accountId: zone.account_id, metadata: { name: zone.name } });
    return reply.send({ ok: true, data: { deleted: true } });
  });

  app.post<{ Params: { id: string }; Body: z.infer<typeof dnsRecordInput> }>('/api/v1/dns/zones/:id/records', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const zone = await zoneFor(req, req.params.id);
    const body = dnsRecordInput.parse(req.body);
    const res = await query<{ id: string }>(
      'INSERT INTO dns_records (zone_id, name, type, content, ttl, priority, enabled) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
      [zone.id, body.name, body.type, body.content, body.ttl ?? null, body.priority ?? null, body.enabled],
    );
    await query('UPDATE dns_zones SET serial = serial + 1 WHERE id = $1', [zone.id]);
    const sync = await trySync(zone.id);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'dns.record_create', targetType: 'dns_record', targetId: String(res.rows[0]?.id), accountId: zone.account_id, metadata: body });
    return reply.code(201).send({ ok: true, data: { id: res.rows[0]?.id, sync } });
  });

  app.patch<{ Params: { id: string }; Body: Partial<z.infer<typeof dnsRecordInput>> }>('/api/v1/dns/records/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const rec = await query<{ id: string; zone_id: string; account_id: string | null }>('SELECT r.id, r.zone_id, z.account_id FROM dns_records r JOIN dns_zones z ON z.id = r.zone_id WHERE r.id = $1', [req.params.id]);
    const record = rec.rows[0];
    if (!record) throw notFound('DNS record');
    await zoneFor(req, record.zone_id);
    const body = dnsRecordInput.partial().parse(req.body ?? {});
    const sets: string[] = [];
    const params: unknown[] = [record.id];
    for (const [key, value] of Object.entries(body)) {
      if (value === undefined) continue;
      params.push(value);
      sets.push(`${key} = $${params.length}`);
    }
    if (!sets.length) return reply.send({ ok: true, data: { updated: false } });
    await query(`UPDATE dns_records SET ${sets.join(', ')} WHERE id = $1`, params);
    await query('UPDATE dns_zones SET serial = serial + 1 WHERE id = $1', [record.zone_id]);
    const sync = await trySync(record.zone_id);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'dns.record_update', targetType: 'dns_record', targetId: record.id, accountId: record.account_id, metadata: body });
    return reply.send({ ok: true, data: { updated: true, sync } });
  });

  app.delete<{ Params: { id: string } }>('/api/v1/dns/records/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const rec = await query<{ id: string; zone_id: string; account_id: string | null }>('SELECT r.id, r.zone_id, z.account_id FROM dns_records r JOIN dns_zones z ON z.id = r.zone_id WHERE r.id = $1', [req.params.id]);
    const record = rec.rows[0];
    if (!record) throw notFound('DNS record');
    await zoneFor(req, record.zone_id);
    await query('DELETE FROM dns_records WHERE id = $1', [record.id]);
    await query('UPDATE dns_zones SET serial = serial + 1 WHERE id = $1', [record.zone_id]);
    const sync = await trySync(record.zone_id);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'dns.record_delete', targetType: 'dns_record', targetId: record.id, accountId: record.account_id });
    return reply.send({ ok: true, data: { deleted: true, sync } });
  });

  app.post<{ Params: { id: string } }>('/api/v1/dns/zones/:id/sync', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    await zoneFor(req, req.params.id);
    const sync = await trySync(req.params.id);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'dns.zone_sync', targetType: 'dns_zone', targetId: req.params.id });
    return reply.send({ ok: true, data: sync });
  });

  app.get<{ Params: { id: string } }>('/api/v1/dns/zones/:id/check', async (req, reply) => {
    await zoneFor(req, req.params.id);
    const node = await query<{ node_id: string }>('SELECT a.node_id FROM dns_zones z JOIN accounts a ON a.id = z.account_id WHERE z.id = $1', [req.params.id]);
    if (!node.rows[0]) return reply.send({ ok: true, data: { ok: false, output: 'Zone is not attached to an account node' } });
    const { agentCall, getAgentNode } = await import('../lib/agent.js');
    const agent = await getAgentNode(node.rows[0].node_id);
    const zone = await query<{ name: string }>('SELECT name FROM dns_zones WHERE id = $1', [req.params.id]);
    const result = await agentCall(agent, 'dns.zone.check', { name: zone.rows[0]!.name }, { timeoutMs: 20_000 });
    return reply.send({ ok: true, data: result });
  });

  app.get<{ Querystring: { host: string; type?: string } }>('/api/v1/dns/lookup', async (req, reply) => {
    auth(req);
    const type = (req.query.type ?? 'A').toUpperCase() as 'A' | 'AAAA' | 'CNAME' | 'MX' | 'TXT' | 'NS' | 'SRV' | 'CAA';
    if (!req.query.host || !/^[a-z0-9.*_-]+$/i.test(req.query.host)) throw badRequest('Invalid hostname');
    const resolver = new Resolver({ timeout: 4000, tries: 2 });
    resolver.setServers(['1.1.1.1', '8.8.8.8']);
    try {
      const answer = await resolver.resolve(req.query.host, type);
      return reply.send({ ok: true, data: { host: req.query.host, type, answer } });
    } catch (err) {
      return reply.send({ ok: true, data: { host: req.query.host, type, answer: [], error: err instanceof Error ? err.message : 'Lookup failed' } });
    }
  });
}
