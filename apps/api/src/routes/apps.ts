import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { domainSchema } from '@bpanel/shared';
import { query } from '../db.js';
import { clientIp, requireRole, resolveAccount } from '../lib/acl.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { agentCall, getAgentNode } from '../lib/agent.js';

const appSchema = z.object({
  account_id: z.string().uuid().optional(),
  name: z.string().trim().toLowerCase().min(2).max(40).regex(/^[a-z0-9-]+$/, 'Use lowercase letters, numbers and hyphens'),
  kind: z.enum(['node', 'python', 'ruby']),
  app_root: z.string().trim().min(1).max(500),
  startup_file: z.string().trim().max(200).default('app.js'),
  port: z.coerce.number().int().min(1024).max(65535),
  env: z.record(z.string().max(64), z.string().max(2000)).default({}),
  domain: domainSchema.optional(),
});

export async function appRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { account_id?: string } }>('/api/v1/apps', async (req, reply) => {
    const account = await resolveAccount(req, req.query.account_id);
    const res = await query('SELECT * FROM applications WHERE account_id = $1 ORDER BY created_at DESC', [account.id]);
    return reply.send({ ok: true, data: { items: res.rows } });
  });

  app.post<{ Body: z.infer<typeof appSchema> }>('/api/v1/apps', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = appSchema.parse(req.body);
    const account = await resolveAccount(req, body.account_id);
    const existing = await query('SELECT 1 FROM applications WHERE account_id = $1 AND name = $2', [account.id, body.name]);
    if (existing.rowCount) throw conflict('An application with that name already exists');
    const node = await getAgentNode(account.node_id);
    const result = await agentCall<{ unit: string; status: string; url: string }>(node, 'apps.create', {
      username: account.username,
      name: body.name,
      kind: body.kind,
      app_root: body.app_root,
      startup_file: body.startup_file,
      port: body.port,
      env: body.env,
    }, { timeoutMs: 120_000 });
    const res = await query<{ id: string }>(
      `INSERT INTO applications (account_id, kind, name, app_root, startup_file, runtime_version, port, env, status, systemd_unit)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10) RETURNING id`,
      [account.id, body.kind, body.name, body.app_root, body.startup_file, body.kind, body.port, JSON.stringify(body.env), result.status, result.unit],
    );
    if (body.domain) {
      await query(
        `INSERT INTO domains (account_id, name, type, docroot, php_version) VALUES ($1,$2,'subdomain',$3,NULL)
         ON CONFLICT (account_id, name) DO NOTHING`,
        [account.id, body.domain, `${account.home_dir}/public_html`],
      );
      await agentCall(node, 'sites.create', {
        username: account.username,
        domain: body.domain,
        docroot: `${account.home_dir}/public_html`,
        kind: 'proxy',
        proxy_target: `http://127.0.0.1:${body.port}`,
      }, { timeoutMs: 60_000 });
    }
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'app.create', targetType: 'application', targetId: String(res.rows[0]?.id), accountId: account.id, nodeId: account.node_id, metadata: { name: body.name, kind: body.kind, port: body.port } });
    return reply.code(201).send({ ok: true, data: { id: res.rows[0]?.id, ...result } });
  });

  app.post<{ Params: { id: string }; Body: { action: 'start' | 'stop' | 'restart' } }>('/api/v1/apps/:id/action', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const rec = await query<{ id: string; account_id: string; node_id: string; username: string; name: string }>(
      'SELECT ap.id, ap.account_id, a.node_id, a.username, ap.name FROM applications ap JOIN accounts a ON a.id = ap.account_id WHERE ap.id = $1',
      [req.params.id],
    );
    const application = rec.rows[0];
    if (!application) throw notFound('Application');
    await resolveAccount(req, application.account_id);
    const body = z.object({ action: z.enum(['start', 'stop', 'restart']) }).parse(req.body);
    const node = await getAgentNode(application.node_id);
    const result = await agentCall(node, 'apps.action', { username: application.username, name: application.name, action: body.action }, { timeoutMs: 60_000 });
    await query('UPDATE applications SET status = $2 WHERE id = $1', [application.id, (result as { status?: string }).status ?? body.action]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: `app.${body.action}`, targetType: 'application', targetId: application.id, accountId: application.account_id, nodeId: application.node_id });
    return reply.send({ ok: true, data: result });
  });

  app.get<{ Params: { id: string } }>('/api/v1/apps/:id/logs', async (req, reply) => {
    const rec = await query<{ account_id: string; node_id: string; username: string; name: string }>(
      'SELECT ap.account_id, a.node_id, a.username, ap.name FROM applications ap JOIN accounts a ON a.id = ap.account_id WHERE ap.id = $1',
      [req.params.id],
    );
    const application = rec.rows[0];
    if (!application) throw notFound('Application');
    await resolveAccount(req, application.account_id);
    const node = await getAgentNode(application.node_id);
    const data = await agentCall(node, 'apps.logs', { username: application.username, name: application.name, lines: 200 }, { timeoutMs: 20_000 });
    return reply.send({ ok: true, data });
  });

  app.delete<{ Params: { id: string } }>('/api/v1/apps/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const rec = await query<{ id: string; account_id: string; node_id: string; username: string; name: string }>(
      'SELECT ap.id, ap.account_id, a.node_id, a.username, ap.name FROM applications ap JOIN accounts a ON a.id = ap.account_id WHERE ap.id = $1',
      [req.params.id],
    );
    const application = rec.rows[0];
    if (!application) throw notFound('Application');
    await resolveAccount(req, application.account_id);
    const node = await getAgentNode(application.node_id);
    await agentCall(node, 'apps.delete', { username: application.username, name: application.name }, { timeoutMs: 60_000 });
    await query('DELETE FROM applications WHERE id = $1', [application.id]);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'app.delete', targetType: 'application', targetId: application.id, accountId: application.account_id, nodeId: application.node_id });
    return reply.send({ ok: true, data: { deleted: true } });
  });

  app.post<{ Params: { id: string } }>('/api/v1/apps/:id/refresh', async (req, reply) => {
    const rec = await query<{ id: string; account_id: string; node_id: string; username: string; name: string }>(
      'SELECT ap.id, ap.account_id, a.node_id, a.username, ap.name FROM applications ap JOIN accounts a ON a.id = ap.account_id WHERE ap.id = $1',
      [req.params.id],
    );
    const application = rec.rows[0];
    if (!application) throw notFound('Application');
    await resolveAccount(req, application.account_id);
    const node = await getAgentNode(application.node_id);
    const data = await agentCall<{ status: string }>(node, 'apps.status', { username: application.username, name: application.name }, { timeoutMs: 15_000 });
    await query('UPDATE applications SET status = $2 WHERE id = $1', [application.id, data.status]);
    return reply.send({ ok: true, data });
  });
}
