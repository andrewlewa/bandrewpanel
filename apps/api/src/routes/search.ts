import type { FastifyInstance } from 'fastify';
import { query } from '../db.js';
import { auth, accountScopeSql } from '../lib/acl.js';

export async function searchRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { q?: string } }>('/api/v1/search', async (req, reply) => {
    const actor = auth(req);
    const q = (req.query.q ?? '').trim();
    if (q.length < 2) return reply.send({ ok: true, data: { accounts: [], domains: [], mailboxes: [], nodes: [] } });
    const like = `%${q.toLowerCase()}%`;
    const results: Record<string, unknown[]> = { accounts: [], domains: [], mailboxes: [], nodes: [] };

    if (actor.role === 'admin') {
      results.accounts = (await query('SELECT id, username, domain, status FROM accounts WHERE lower(username) LIKE $1 OR lower(domain) LIKE $1 LIMIT 6', [like])).rows;
      results.domains = (await query('SELECT id, name, type, account_id, ssl_status FROM domains WHERE lower(name) LIKE $1 LIMIT 6', [like])).rows;
      results.mailboxes = (await query('SELECT id, email, mail_domain_id FROM mail_accounts WHERE lower(email) LIKE $1 LIMIT 6', [like])).rows;
      results.nodes = (await query('SELECT id, name, address, status FROM nodes WHERE lower(name) LIKE $1 OR address LIKE $1 LIMIT 6', [like])).rows;
    } else {
      const scope = accountScopeSql('a', 2, actor.userId, actor.role);
      results.accounts = (await query(`SELECT a.id, a.username, a.domain, a.status FROM accounts a WHERE (lower(a.username) LIKE $1 OR lower(a.domain) LIKE $1) AND ${scope.sql} LIMIT 6`, [like, ...scope.params])).rows;
      results.domains = (await query(`SELECT d.id, d.name, d.type, d.account_id, d.ssl_status FROM domains d JOIN accounts a ON a.id = d.account_id WHERE lower(d.name) LIKE $1 AND ${scope.sql} LIMIT 6`, [like, ...scope.params])).rows;
      results.mailboxes = (await query(`SELECT ma.id, ma.email, ma.mail_domain_id FROM mail_accounts ma JOIN mail_domains md ON md.id = ma.mail_domain_id JOIN accounts a ON a.id = md.account_id WHERE lower(ma.email) LIKE $1 AND ${scope.sql} LIMIT 6`, [like, ...scope.params])).rows;
    }
    return reply.send({ ok: true, data: results });
  });
}
