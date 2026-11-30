import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { domainSchema } from '@bpanel/shared';
import { query } from '../db.js';
import { clientIp, requireRole, resolveAccount } from '../lib/acl.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, notFound } from '../lib/errors.js';
import { agentCall, getAgentNode } from '../lib/agent.js';

export async function sslRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { account_id?: string } }>('/api/v1/ssl', async (req, reply) => {
    const account = await resolveAccount(req, req.query.account_id);
    const domains = await query(
      `SELECT d.id AS domain_id, d.name, d.ssl_status,
              s.id AS certificate_id, s.kind, s.status, s.issuer, s.issued_at, s.expires_at, s.auto_renew, s.last_error
       FROM domains d LEFT JOIN ssl_certificates s ON s.domain = d.name AND s.account_id = d.account_id
       WHERE d.account_id = $1 ORDER BY d.name`,
      [account.id],
    );
    const node = await getAgentNode(account.node_id);
    let certbot = false;
    try {
      const health = (await agentCall(node, 'system.health', {}, { timeoutMs: 8_000 })) as { capabilities?: Record<string, unknown> };
      certbot = health.capabilities?.certbot === true;
    } catch {
      certbot = false;
    }
    return reply.send({ ok: true, data: { items: domains.rows, certbot } });
  });

  app.post<{ Body: { account_id?: string; domain: string; kind: 'letsencrypt' | 'selfsigned'; email?: string } }>('/api/v1/ssl/issue', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({ account_id: z.string().uuid().optional(), domain: domainSchema, kind: z.enum(['letsencrypt', 'selfsigned']), email: z.string().email().optional() }).parse(req.body);
    const account = await resolveAccount(req, body.account_id);
    const domainRow = await query<{ id: string; docroot: string }>('SELECT id, docroot FROM domains WHERE account_id = $1 AND name = $2', [account.id, body.domain]);
    if (!domainRow.rows[0]) throw notFound('Domain');
    const node = await getAgentNode(account.node_id);
    const params: Record<string, unknown> = { domain: body.domain };
    if (body.kind === 'letsencrypt') {
      if (!body.email) throw badRequest('An email address is required for Let’s Encrypt');
      params.docroot = domainRow.rows[0].docroot;
      params.email = body.email;
      await agentCall(node, 'ssl.issue', params, { timeoutMs: 300_000 });
    } else {
      await agentCall(node, 'ssl.selfsigned', params, { timeoutMs: 60_000 });
    }
    const expires = new Date(Date.now() + (body.kind === 'selfsigned' ? 365 : 90) * 86400_000);
    await query(
      `INSERT INTO ssl_certificates (account_id, domain, kind, status, issuer, issued_at, expires_at, auto_renew)
       VALUES ($1,$2,$3,'active',$4,now(),$5,true)
       ON CONFLICT (account_id, domain) DO UPDATE SET kind = EXCLUDED.kind, status = 'active', issuer = EXCLUDED.issuer, issued_at = now(), expires_at = EXCLUDED.expires_at, last_error = NULL`,
      [account.id, body.domain, body.kind, body.kind === 'selfsigned' ? 'BPanel self-signed' : "Let's Encrypt", expires],
    );
    await query("UPDATE domains SET ssl_status = 'active' WHERE id = $1", [domainRow.rows[0].id]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'ssl.issue', targetType: 'domain', targetId: domainRow.rows[0].id, accountId: account.id, nodeId: account.node_id, metadata: { domain: body.domain, kind: body.kind } });
    return reply.send({ ok: true, data: { issued: true, domain: body.domain, kind: body.kind, expires_at: expires } });
  });

  app.post<{ Params: { id: string } }>('/api/v1/ssl/:id/renew', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const rec = await query<{ id: string; account_id: string; domain: string; kind: string; node_id: string; docroot: string }>(
      'SELECT s.id, s.account_id, s.domain, s.kind, a.node_id, d.docroot FROM ssl_certificates s JOIN accounts a ON a.id = s.account_id LEFT JOIN domains d ON d.account_id = s.account_id AND d.name = s.domain WHERE s.id = $1',
      [req.params.id],
    );
    const cert = rec.rows[0];
    if (!cert) throw notFound('Certificate');
    await resolveAccount(req, cert.account_id);
    const node = await getAgentNode(cert.node_id);
    if (cert.kind === 'letsencrypt') {
      const email = String((await query<{ value: string }>("SELECT value FROM settings WHERE key = 'ssl.acme_email'")).rows[0]?.value ?? '');
      if (!email) throw badRequest('Configure ssl.acme_email in Settings first');
      await agentCall(node, 'ssl.issue', { domain: cert.domain, docroot: cert.docroot, email }, { timeoutMs: 300_000 });
    } else {
      await agentCall(node, 'ssl.selfsigned', { domain: cert.domain }, { timeoutMs: 60_000 });
    }
    const expires = new Date(Date.now() + (cert.kind === 'letsencrypt' ? 90 : 365) * 86400_000);
    await query("UPDATE ssl_certificates SET status = 'active', issued_at = now(), expires_at = $2, last_error = NULL WHERE id = $1", [cert.id, expires]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'ssl.renew', targetType: 'ssl_certificate', targetId: cert.id, accountId: cert.account_id, nodeId: cert.node_id, metadata: { domain: cert.domain } });
    return reply.send({ ok: true, data: { renewed: true, expires_at: expires } });
  });

  app.post<{ Body: { account_id?: string; domain: string; cert_pem: string; key_pem: string; chain_pem?: string } }>('/api/v1/ssl/install', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({ account_id: z.string().uuid().optional(), domain: domainSchema, cert_pem: z.string().min(50).max(200_000), key_pem: z.string().min(50).max(200_000), chain_pem: z.string().max(200_000).optional() }).parse(req.body);
    const account = await resolveAccount(req, body.account_id);
    const node = await getAgentNode(account.node_id);
    await agentCall(node, 'ssl.install', { domain: body.domain, cert_pem: body.cert_pem, key_pem: body.key_pem, chain_pem: body.chain_pem ?? '', force_https: true }, { timeoutMs: 60_000 });
    const domainRow = await query<{ id: string }>('SELECT id FROM domains WHERE account_id = $1 AND name = $2', [account.id, body.domain]);
    await query(
      `INSERT INTO ssl_certificates (account_id, domain, kind, status, issuer, issued_at, expires_at, auto_renew, cert_pem, chain_pem)
       VALUES ($1,$2,'custom','active','Custom certificate',now(),now() + interval '1 year',false,$3,$4)
       ON CONFLICT (account_id, domain) DO UPDATE SET kind = 'custom', status = 'active', cert_pem = EXCLUDED.cert_pem, chain_pem = EXCLUDED.chain_pem, issued_at = now()`,
      [account.id, body.domain, body.cert_pem, body.chain_pem ?? null],
    );
    if (domainRow.rows[0]) await query("UPDATE domains SET ssl_status = 'active' WHERE id = $1", [domainRow.rows[0].id]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'ssl.install', targetType: 'domain', targetId: body.domain, accountId: account.id, nodeId: account.node_id });
    return reply.send({ ok: true, data: { installed: true } });
  });

  app.get<{ Params: { id: string } }>('/api/v1/ssl/:id', async (req, reply) => {
    const rec = await query('SELECT id, account_id, domain, kind, status, issuer, issued_at, expires_at, auto_renew, last_error FROM ssl_certificates WHERE id = $1', [req.params.id]);
    if (!rec.rows[0]) throw notFound('Certificate');
    await resolveAccount(req, String(rec.rows[0].account_id));
    return reply.send({ ok: true, data: rec.rows[0] });
  });
}
