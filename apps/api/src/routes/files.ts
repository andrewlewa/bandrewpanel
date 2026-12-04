import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { query } from '../db.js';
import { clientIp, requireRole, resolveAccount } from '../lib/acl.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, forbidden } from '../lib/errors.js';
import { agentCall, agentDownload, agentUpload, getAgentNode } from '../lib/agent.js';

async function context(req: Parameters<typeof resolveAccount>[0], accountId?: string) {
  const account = await resolveAccount(req, accountId);
  const node = await getAgentNode(account.node_id);
  return { account, node, username: account.username };
}

export async function fileRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { account_id?: string; path?: string; show_hidden?: string } }>('/api/v1/files', async (req, reply) => {
    requireRole(req, 'admin', 'reseller', 'client');
    const { account, node } = await context(req, req.query.account_id);
    const data = await agentCall(node, 'files.list', { username: account.username, path: req.query.path ?? '', show_hidden: req.query.show_hidden === '1' }, { timeoutMs: 30_000 });
    return reply.send({ ok: true, data: { ...(data as object), account_id: account.id } });
  });

  app.get<{ Querystring: { account_id?: string; path: string } }>('/api/v1/files/read', async (req, reply) => {
    requireRole(req, 'admin', 'reseller', 'client');
    if (!req.query.path) throw badRequest('path is required');
    const { account, node } = await context(req, req.query.account_id);
    const data = await agentCall(node, 'files.read', { username: account.username, path: req.query.path }, { timeoutMs: 30_000 });
    return reply.send({ ok: true, data });
  });

  app.get<{ Querystring: { account_id?: string; path: string } }>('/api/v1/files/stat', async (req, reply) => {
    requireRole(req, 'admin', 'reseller', 'client');
    if (!req.query.path) throw badRequest('path is required');
    const { account, node } = await context(req, req.query.account_id);
    const data = await agentCall(node, 'files.stat', { username: account.username, path: req.query.path }, { timeoutMs: 30_000 });
    return reply.send({ ok: true, data });
  });

  app.get<{ Querystring: { account_id?: string; path: string } }>('/api/v1/files/download', async (req, reply) => {
    requireRole(req, 'admin', 'reseller', 'client');
    if (!req.query.path) throw badRequest('path is required');
    const { account, node } = await context(req, req.query.account_id);
    const file = await agentDownload(node, account.username, req.query.path);
    const safeName = file.filename.replace(/["\\\r\n]/g, '_');
    return reply
      .header('content-type', file.contentType)
      .header('content-length', String(file.data.length))
      .header('content-disposition', `attachment; filename="${safeName}"`)
      .send(file.data);
  });

  app.post<{ Body: { account_id?: string; path: string; content: string } }>('/api/v1/files/write', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({ account_id: z.string().uuid().optional(), path: z.string().min(1).max(4096), content: z.string().max(8 * 1024 * 1024) }).parse(req.body);
    const { account, node } = await context(req, body.account_id);
    const data = await agentCall(node, 'files.write', { username: account.username, path: body.path, content: body.content }, { timeoutMs: 30_000 });
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'file.write', targetType: 'file', targetId: body.path, accountId: account.id, nodeId: account.node_id });
    return reply.send({ ok: true, data });
  });

  app.post<{ Body: { account_id?: string; path: string } }>('/api/v1/files/mkdir', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({ account_id: z.string().uuid().optional(), path: z.string().min(1).max(4096) }).parse(req.body);
    const { account, node } = await context(req, body.account_id);
    const data = await agentCall(node, 'files.mkdir', { username: account.username, path: body.path }, { timeoutMs: 30_000 });
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'file.mkdir', targetType: 'directory', targetId: body.path, accountId: account.id, nodeId: account.node_id });
    return reply.send({ ok: true, data });
  });

  app.post<{ Body: { account_id?: string; from: string; to: string } }>('/api/v1/files/rename', async (req, reply) => {
    requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({ account_id: z.string().uuid().optional(), from: z.string().min(1).max(4096), to: z.string().min(1).max(4096) }).parse(req.body);
    const { account, node } = await context(req, body.account_id);
    const data = await agentCall(node, 'files.rename', { username: account.username, from: body.from, to: body.to }, { timeoutMs: 30_000 });
    return reply.send({ ok: true, data });
  });

  app.post<{ Body: { account_id?: string; from: string; to: string } }>('/api/v1/files/copy', async (req, reply) => {
    requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({ account_id: z.string().uuid().optional(), from: z.string().min(1).max(4096), to: z.string().min(1).max(4096) }).parse(req.body);
    const { account, node } = await context(req, body.account_id);
    const data = await agentCall(node, 'files.copy', { username: account.username, from: body.from, to: body.to }, { timeoutMs: 120_000 });
    return reply.send({ ok: true, data });
  });

  app.post<{ Body: { account_id?: string; path: string; permanent?: boolean } }>('/api/v1/files/delete', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({ account_id: z.string().uuid().optional(), path: z.string().min(1).max(4096), permanent: z.boolean().default(false) }).parse(req.body);
    const { account, node } = await context(req, body.account_id);
    const cleanPath = body.path.replace(/^\/+|\/+$/g, '');
    if (['etc', 'logs', 'public_html', 'tmp'].includes(cleanPath)) throw forbidden(`${cleanPath} is a protected account directory`);
    const data = await agentCall(node, 'files.delete', { username: account.username, path: body.path, permanent: body.permanent }, { timeoutMs: 60_000 });
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: body.permanent ? 'file.delete' : 'file.trash', targetType: 'file', targetId: body.path, accountId: account.id, nodeId: account.node_id });
    return reply.send({ ok: true, data });
  });

  app.post<{ Body: { account_id?: string; path: string; mode: string } }>('/api/v1/files/chmod', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({ account_id: z.string().uuid().optional(), path: z.string().min(1).max(4096), mode: z.string().regex(/^[0-7]{3,4}$/) }).parse(req.body);
    const { account, node } = await context(req, body.account_id);
    const data = await agentCall(node, 'files.chmod', { username: account.username, path: body.path, mode: body.mode }, { timeoutMs: 30_000 });
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'file.chmod', targetType: 'file', targetId: body.path, accountId: account.id, nodeId: account.node_id, metadata: { mode: body.mode } });
    return reply.send({ ok: true, data });
  });

  app.post<{ Body: { account_id?: string; paths: string[]; destination: string; format?: string } }>('/api/v1/files/compress', async (req, reply) => {
    requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({ account_id: z.string().uuid().optional(), paths: z.array(z.string().max(4096)).min(1).max(50), destination: z.string().min(1).max(4096), format: z.enum(['tar.gz', 'zip']).default('tar.gz') }).parse(req.body);
    const { account, node } = await context(req, body.account_id);
    const data = await agentCall(node, 'files.compress', { username: account.username, paths: body.paths, destination: body.destination, format: body.format }, { timeoutMs: 300_000 });
    return reply.send({ ok: true, data });
  });

  app.post<{ Body: { account_id?: string; path: string; destination?: string } }>('/api/v1/files/extract', async (req, reply) => {
    requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({ account_id: z.string().uuid().optional(), path: z.string().min(1).max(4096), destination: z.string().max(4096).optional() }).parse(req.body);
    const { account, node } = await context(req, body.account_id);
    const data = await agentCall(node, 'files.extract', { username: account.username, path: body.path, destination: body.destination ?? '' }, { timeoutMs: 300_000 });
    return reply.send({ ok: true, data });
  });

  app.get<{ Querystring: { account_id?: string } }>('/api/v1/files/trash', async (req, reply) => {
    requireRole(req, 'admin', 'reseller', 'client');
    const { account, node } = await context(req, req.query.account_id);
    const data = await agentCall(node, 'files.trash.list', { username: account.username }, { timeoutMs: 30_000 });
    return reply.send({ ok: true, data });
  });

  app.post<{ Body: { account_id?: string; id: string } }>('/api/v1/files/trash/restore', async (req, reply) => {
    requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({ account_id: z.string().uuid().optional(), id: z.string().max(64) }).parse(req.body);
    const { account, node } = await context(req, body.account_id);
    const data = await agentCall(node, 'files.trash.restore', { username: account.username, id: body.id }, { timeoutMs: 60_000 });
    return reply.send({ ok: true, data });
  });

  app.post<{ Body: { account_id?: string } }>('/api/v1/files/trash/empty', async (req, reply) => {
    requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({ account_id: z.string().uuid().optional() }).parse(req.body ?? {});
    const { account, node } = await context(req, body.account_id);
    const data = await agentCall(node, 'files.trash.empty', { username: account.username }, { timeoutMs: 60_000 });
    return reply.send({ ok: true, data });
  });

  app.get<{ Querystring: { account_id?: string; path?: string } }>('/api/v1/files/disk-usage', async (req, reply) => {
    requireRole(req, 'admin', 'reseller', 'client');
    const { account, node } = await context(req, req.query.account_id);
    const data = await agentCall(node, 'files.disk_usage', { username: account.username, path: req.query.path ?? '' }, { timeoutMs: 120_000 });
    return reply.send({ ok: true, data });
  });

  app.get<{ Querystring: { account_id?: string; q: string; path?: string } }>('/api/v1/files/search', async (req, reply) => {
    requireRole(req, 'admin', 'reseller', 'client');
    if (!req.query.q || req.query.q.length < 2) throw badRequest('Search for at least two characters');
    const { account, node } = await context(req, req.query.account_id);
    const data = await agentCall(node, 'files.search', { username: account.username, q: req.query.q, path: req.query.path ?? '' }, { timeoutMs: 60_000 });
    return reply.send({ ok: true, data });
  });

  app.post<{ Querystring: { account_id?: string; path: string; overwrite?: string } }>('/api/v1/files/upload', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    if (!req.query.path) throw badRequest('path is required');
    const { account, node } = await context(req, req.query.account_id);
    const file = await req.file({ limits: { fileSize: 256 * 1024 * 1024 } });
    if (!file) throw badRequest('No file was uploaded');
    const buffer = await file.toBuffer();
    if (buffer.length > 256 * 1024 * 1024) throw badRequest('Uploads are limited to 256 MB');
    const data = await agentUpload(node, account.username, req.query.path, buffer, req.query.overwrite === '1');
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'file.upload', targetType: 'file', targetId: req.query.path, accountId: account.id, nodeId: account.node_id, metadata: { size: buffer.length, name: file.filename } });
    return reply.send({ ok: true, data });
  });
}
