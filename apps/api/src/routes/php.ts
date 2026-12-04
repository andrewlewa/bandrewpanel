import type { FastifyInstance } from 'fastify';
import { auth, resolveAccount } from '../lib/acl.js';
import { defaultPhpNodeId, phpVersionsForNode } from '../lib/php.js';

export async function phpRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { node_id?: string; account_id?: string } }>('/api/v1/php/versions', async (req, reply) => {
    auth(req);
    let nodeId = req.query.node_id?.trim() || null;
    if (req.query.account_id) {
      const account = await resolveAccount(req, req.query.account_id);
      nodeId = account.node_id;
    }
    if (!nodeId) nodeId = await defaultPhpNodeId();
    if (!nodeId) return reply.send({ ok: true, data: { versions: [] } });
    return reply.send({ ok: true, data: { versions: await phpVersionsForNode(nodeId) } });
  });
}
