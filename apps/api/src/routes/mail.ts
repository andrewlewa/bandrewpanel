import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { domainSchema } from '@bpanel/shared';
import { Resolver } from 'node:dns/promises';
import { query } from '../db.js';
import { auth, clientIp, requireRole, resolveAccount } from '../lib/acl.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { decrypt, encrypt } from '../lib/crypto.js';
import { agentCall, getAgentNode } from '../lib/agent.js';
import { syncMailDomain } from '../lib/provision.js';

async function mailDomainAccess(req: Parameters<typeof resolveAccount>[0], id: string): Promise<{ id: string; account_id: string; domain: string; node_id: string; username: string; home_dir: string; catch_all: string | null }> {
  const res = await query<{ id: string; account_id: string; domain: string; node_id: string; username: string; home_dir: string; catch_all: string | null }>(
    `SELECT m.id, m.account_id, m.domain, m.catch_all, a.node_id, a.username, a.home_dir
     FROM mail_domains m JOIN accounts a ON a.id = m.account_id WHERE m.id = $1`,
    [id],
  );
  const domain = res.rows[0];
  if (!domain) throw notFound('Mail domain');
  await resolveAccount(req, domain.account_id);
  return domain;
}

async function syncSafe(id: string): Promise<{ synced: boolean; error?: string }> {
  try {
    await syncMailDomain(id);
    return { synced: true };
  } catch (err) {
    return { synced: false, error: err instanceof Error ? err.message : 'Mail sync failed' };
  }
}

async function sieveSafe(mailAccountId: string): Promise<{ synced: boolean; error?: string }> {
  try {
    const rec = await query<{ id: string; email: string; domain: string; node_id: string; spam_enabled: boolean }>(
      `SELECT a.id, a.email, m.domain, m.spam_enabled, acc.node_id FROM mail_accounts a
       JOIN mail_domains m ON m.id = a.mail_domain_id JOIN accounts acc ON acc.id = m.account_id
       WHERE a.id = $1`,
      [mailAccountId],
    );
    const mailbox = rec.rows[0];
    if (!mailbox) throw notFound('Mailbox');
    const [ar, filters] = await Promise.all([
      query<{ subject: string; body: string }>(
        `SELECT subject, body FROM mail_autoresponders WHERE mail_account_id = $1 AND enabled = true
         AND (start_at IS NULL OR start_at <= now()) AND (end_at IS NULL OR end_at >= now()) ORDER BY created_at DESC LIMIT 1`,
        [mailbox.id],
      ),
      query<{ name: string; rules: unknown; action: string; action_value: string | null; enabled: boolean }>(
        'SELECT name, rules, action, action_value, enabled FROM mail_filters WHERE mail_account_id = $1 ORDER BY created_at',
        [mailbox.id],
      ),
    ]);
    const node = await getAgentNode(mailbox.node_id);
    await agentCall(node, 'mail.sieve.sync', {
      domain: mailbox.domain,
      email: mailbox.email,
      autoresponder: ar.rows[0] ? { subject: ar.rows[0].subject, body: ar.rows[0].body } : null,
      filters: [
        ...(mailbox.spam_enabled ? [{ name: 'Spam', rules: [{ field: 'x-spam-flag', op: 'is', value: 'YES' }], action: 'move', action_value: 'Junk', enabled: true }] : []),
        ...filters.rows.map((f) => ({ name: f.name, rules: f.rules, action: f.action, action_value: f.action_value, enabled: f.enabled })),
      ],
    }, { timeoutMs: 30_000 });
    return { synced: true };
  } catch (err) {
    return { synced: false, error: err instanceof Error ? err.message : 'Sieve sync failed' };
  }
}

async function mailboxAccess(req: Parameters<typeof resolveAccount>[0], id: string): Promise<{ id: string; account_id: string; email: string; domain: string; node_id: string }> {
  const rec = await query<{ id: string; account_id: string; email: string; domain: string; node_id: string }>(
    `SELECT a.id, m.account_id, a.email, m.domain, acc.node_id FROM mail_accounts a
     JOIN mail_domains m ON m.id = a.mail_domain_id JOIN accounts acc ON acc.id = m.account_id WHERE a.id = $1`,
    [id],
  );
  const mailbox = rec.rows[0];
  if (!mailbox) throw notFound('Mailbox');
  await resolveAccount(req, mailbox.account_id);
  return mailbox;
}

export async function mailRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { account_id?: string } }>('/api/v1/mail', async (req, reply) => {
    const account = await resolveAccount(req, req.query.account_id);
    const domains = await query(
      `SELECT m.*, (SELECT count(*)::int FROM mail_accounts a WHERE a.mail_domain_id = m.id) AS account_count,
              (SELECT coalesce(sum(used_mb),0) FROM mail_accounts a WHERE a.mail_domain_id = m.id) AS used_mb
       FROM mail_domains m WHERE m.account_id = $1 ORDER BY m.domain`,
      [account.id],
    );
    const accounts = await query(
      `SELECT a.*, m.domain FROM mail_accounts a JOIN mail_domains m ON m.id = a.mail_domain_id WHERE m.account_id = $1 ORDER BY a.email`,
      [account.id],
    );
    const aliases = await query(
      `SELECT al.*, m.domain, al.source, al.destination FROM mail_aliases al JOIN mail_domains m ON m.id = al.mail_domain_id WHERE m.account_id = $1 ORDER BY al.source`,
      [account.id],
    );
    const autoresponders = await query(
      `SELECT ar.*, a.email FROM mail_autoresponders ar JOIN mail_accounts a ON a.id = ar.mail_account_id JOIN mail_domains m ON m.id = a.mail_domain_id WHERE m.account_id = $1`,
      [account.id],
    );
    const filters = await query(
      `SELECT f.*, a.email FROM mail_filters f JOIN mail_accounts a ON a.id = f.mail_account_id JOIN mail_domains m ON m.id = a.mail_domain_id WHERE m.account_id = $1 ORDER BY f.created_at`,
      [account.id],
    );
    const lists = await query(
      `SELECT l.id, l.name, l.address, l.members, l.enabled, l.created_at, m.domain FROM mailing_lists l JOIN mail_domains m ON m.id = l.mail_domain_id WHERE l.account_id = $1 ORDER BY l.created_at`,
      [account.id],
    );
    return reply.send({ ok: true, data: { domains: domains.rows, accounts: accounts.rows, aliases: aliases.rows, autoresponders: autoresponders.rows, filters: filters.rows, lists: lists.rows } });
  });

  app.post<{ Body: { account_id?: string; domain: string } }>('/api/v1/mail/domains', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({ account_id: z.string().uuid().optional(), domain: domainSchema }).parse(req.body);
    const account = await resolveAccount(req, body.account_id);
    const existing = await query('SELECT 1 FROM mail_domains WHERE domain = $1', [body.domain]);
    if (existing.rowCount) throw conflict('That mail domain already exists');
    const res = await query<{ id: string }>('INSERT INTO mail_domains (account_id, domain) VALUES ($1,$2) RETURNING id', [account.id, body.domain]);
    const sync = await syncSafe(res.rows[0]!.id);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'mail.domain_create', targetType: 'mail_domain', targetId: String(res.rows[0]?.id), accountId: account.id, metadata: { domain: body.domain } });
    return reply.code(201).send({ ok: true, data: { id: res.rows[0]?.id, sync } });
  });

  app.patch<{ Params: { id: string }; Body: { routing?: 'local' | 'remote'; remote_host?: string; catch_all?: string | null; spam_enabled?: boolean } }>('/api/v1/mail/domains/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const domain = await mailDomainAccess(req, req.params.id);
    const body = z.object({
      routing: z.enum(['local', 'remote']).optional(),
      remote_host: z.string().trim().max(253).optional(),
      catch_all: z.string().trim().max(300).nullable().optional(),
      spam_enabled: z.boolean().optional(),
    }).parse(req.body ?? {});
    if (body.routing === 'remote' && !body.remote_host) throw badRequest('A remote mail host is required');
    await query(
      `UPDATE mail_domains SET routing = COALESCE($2, routing), catch_all = $3, spam_enabled = COALESCE($5, spam_enabled),
         metadata = CASE WHEN $4::text IS NULL THEN metadata ELSE metadata || jsonb_build_object('remote_host', $4::text) END
       WHERE id = $1`,
      [domain.id, body.routing ?? null, body.catch_all === undefined ? domain.catch_all : body.catch_all, body.remote_host ?? null, body.spam_enabled ?? null],
    );
    const sync = await syncSafe(domain.id);
    if (body.spam_enabled !== undefined) {
      const boxes = await query<{ id: string }>('SELECT id FROM mail_accounts WHERE mail_domain_id = $1', [domain.id]);
      for (const box of boxes.rows) await sieveSafe(box.id);
    }
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'mail.domain_update', targetType: 'mail_domain', targetId: domain.id, accountId: domain.account_id, metadata: body });
    return reply.send({ ok: true, data: { updated: true, sync } });
  });

  app.delete<{ Params: { id: string } }>('/api/v1/mail/domains/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const domain = await mailDomainAccess(req, req.params.id);
    await query('DELETE FROM mail_domains WHERE id = $1', [domain.id]);
    const node = await getAgentNode(domain.node_id);
    const sync = await agentCall(node, 'mail.domain.delete', { domain: domain.domain }, { timeoutMs: 60_000 }).then(() => ({ synced: true })).catch((err) => ({ synced: false, error: err instanceof Error ? err.message : 'failed' }));
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'mail.domain_delete', targetType: 'mail_domain', targetId: domain.id, accountId: domain.account_id, metadata: { domain: domain.domain } });
    return reply.send({ ok: true, data: { deleted: true, sync } });
  });

  app.post<{ Body: { mail_domain_id: string; local_part: string; password: string; quota_mb?: number } }>('/api/v1/mail/accounts', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({
      mail_domain_id: z.string().uuid(),
      local_part: z.string().trim().toLowerCase().min(1).max(64).regex(/^[a-z0-9][a-z0-9._+-]*$/, 'Invalid mailbox name'),
      password: z.string().min(8).max(200),
      quota_mb: z.coerce.number().int().min(0).max(1_000_000).default(1024),
    }).parse(req.body);
    const domain = await mailDomainAccess(req, body.mail_domain_id);
    const email = `${body.local_part}@${domain.domain}`;
    const existing = await query('SELECT 1 FROM mail_accounts WHERE email = $1', [email]);
    if (existing.rowCount) throw conflict('That mailbox already exists');
    const res = await query<{ id: string }>(
      'INSERT INTO mail_accounts (mail_domain_id, email, local_part, password_enc, quota_mb) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [domain.id, email, body.local_part, encrypt(body.password), body.quota_mb],
    );
    const sync = await syncSafe(domain.id);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'mail.account_create', targetType: 'mail_account', targetId: String(res.rows[0]?.id), accountId: domain.account_id, metadata: { email } });
    return reply.code(201).send({ ok: true, data: { id: res.rows[0]?.id, email, sync } });
  });

  app.patch<{ Params: { id: string }; Body: { password?: string; quota_mb?: number; status?: string } }>('/api/v1/mail/accounts/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const rec = await query<{ id: string; mail_domain_id: string; account_id: string; email: string }>(
      'SELECT a.id, a.mail_domain_id, m.account_id, a.email FROM mail_accounts a JOIN mail_domains m ON m.id = a.mail_domain_id WHERE a.id = $1',
      [req.params.id],
    );
    const account = rec.rows[0];
    if (!account) throw notFound('Mailbox');
    await resolveAccount(req, account.account_id);
    const body = z.object({ password: z.string().min(8).max(200).optional(), quota_mb: z.coerce.number().int().min(0).max(1_000_000).optional(), status: z.enum(['active', 'suspended']).optional() }).parse(req.body ?? {});
    if (body.password) await query('UPDATE mail_accounts SET password_enc = $2 WHERE id = $1', [account.id, encrypt(body.password)]);
    if (body.quota_mb !== undefined) await query('UPDATE mail_accounts SET quota_mb = $2 WHERE id = $1', [account.id, body.quota_mb]);
    if (body.status) await query('UPDATE mail_accounts SET status = $2 WHERE id = $1', [account.id, body.status]);
    const sync = await syncSafe(account.mail_domain_id);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'mail.account_update', targetType: 'mail_account', targetId: account.id, accountId: account.account_id, metadata: { fields: Object.keys(body) } });
    return reply.send({ ok: true, data: { updated: true, sync } });
  });

  app.delete<{ Params: { id: string } }>('/api/v1/mail/accounts/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const rec = await query<{ id: string; mail_domain_id: string; account_id: string; email: string }>(
      'SELECT a.id, a.mail_domain_id, m.account_id, a.email FROM mail_accounts a JOIN mail_domains m ON m.id = a.mail_domain_id WHERE a.id = $1',
      [req.params.id],
    );
    const account = rec.rows[0];
    if (!account) throw notFound('Mailbox');
    await resolveAccount(req, account.account_id);
    await query('DELETE FROM mail_accounts WHERE id = $1', [account.id]);
    const sync = await syncSafe(account.mail_domain_id);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'mail.account_delete', targetType: 'mail_account', targetId: account.id, accountId: account.account_id, metadata: { email: account.email } });
    return reply.send({ ok: true, data: { deleted: true, sync } });
  });

  app.post<{ Body: { mail_domain_id: string; source: string; destination: string } }>('/api/v1/mail/aliases', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({ mail_domain_id: z.string().uuid(), source: z.string().trim().min(1).max(200), destination: z.string().trim().min(1).max(500) }).parse(req.body);
    const domain = await mailDomainAccess(req, body.mail_domain_id);
    const existing = await query('SELECT 1 FROM mail_aliases WHERE mail_domain_id = $1 AND source = $2', [domain.id, body.source]);
    if (existing.rowCount) throw conflict('That forwarder already exists');
    const res = await query<{ id: string }>('INSERT INTO mail_aliases (mail_domain_id, source, destination) VALUES ($1,$2,$3) RETURNING id', [domain.id, body.source, body.destination]);
    const sync = await syncSafe(domain.id);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'mail.alias_create', targetType: 'mail_alias', targetId: String(res.rows[0]?.id), accountId: domain.account_id, metadata: body });
    return reply.code(201).send({ ok: true, data: { id: res.rows[0]?.id, sync } });
  });

  app.delete<{ Params: { id: string } }>('/api/v1/mail/aliases/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const rec = await query<{ id: string; mail_domain_id: string; account_id: string }>('SELECT al.id, al.mail_domain_id, m.account_id FROM mail_aliases al JOIN mail_domains m ON m.id = al.mail_domain_id WHERE al.id = $1', [req.params.id]);
    const alias = rec.rows[0];
    if (!alias) throw notFound('Forwarder');
    await resolveAccount(req, alias.account_id);
    await query('DELETE FROM mail_aliases WHERE id = $1', [alias.id]);
    const sync = await syncSafe(alias.mail_domain_id);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'mail.alias_delete', targetType: 'mail_alias', targetId: alias.id, accountId: alias.account_id });
    return reply.send({ ok: true, data: { deleted: true, sync } });
  });

  app.post<{ Body: { mail_account_id: string; subject: string; body: string } }>('/api/v1/mail/autoresponders', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({ mail_account_id: z.string().uuid(), subject: z.string().trim().min(1).max(200), body: z.string().max(10000) }).parse(req.body);
    const rec = await query<{ id: string; account_id: string }>('SELECT a.id, m.account_id FROM mail_accounts a JOIN mail_domains m ON m.id = a.mail_domain_id WHERE a.id = $1', [body.mail_account_id]);
    const mailbox = rec.rows[0];
    if (!mailbox) throw notFound('Mailbox');
    await resolveAccount(req, mailbox.account_id);
    const res = await query<{ id: string }>('INSERT INTO mail_autoresponders (mail_account_id, subject, body) VALUES ($1,$2,$3) RETURNING id', [mailbox.id, body.subject, body.body]);
    const applied = await sieveSafe(mailbox.id);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'mail.autoresponder_create', targetType: 'mail_autoresponder', targetId: String(res.rows[0]?.id), accountId: mailbox.account_id });
    return reply.code(201).send({ ok: true, data: { id: res.rows[0]?.id, applied } });
  });

  app.delete<{ Params: { id: string } }>('/api/v1/mail/autoresponders/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const rec = await query<{ id: string; account_id: string; mail_account_id: string }>('SELECT ar.id, m.account_id, ar.mail_account_id FROM mail_autoresponders ar JOIN mail_accounts a ON a.id = ar.mail_account_id JOIN mail_domains m ON m.id = a.mail_domain_id WHERE ar.id = $1', [req.params.id]);
    if (!rec.rows[0]) throw notFound('Autoresponder');
    await resolveAccount(req, rec.rows[0].account_id);
    await query('DELETE FROM mail_autoresponders WHERE id = $1', [req.params.id]);
    const applied = await sieveSafe(rec.rows[0].mail_account_id);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'mail.autoresponder_delete', targetType: 'mail_autoresponder', targetId: req.params.id });
    return reply.send({ ok: true, data: { deleted: true, applied } });
  });

  app.get<{ Querystring: { mail_account_id: string } }>('/api/v1/mail/filters', async (req, reply) => {
    const mailbox = await mailboxAccess(req, req.query.mail_account_id);
    const rows = await query('SELECT * FROM mail_filters WHERE mail_account_id = $1 ORDER BY created_at', [mailbox.id]);
    return reply.send({ ok: true, data: { items: rows.rows } });
  });

  app.post<{ Body: { mail_account_id: string; name: string; rules: unknown; action: string; action_value?: string | null; enabled?: boolean } }>('/api/v1/mail/filters', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({
      mail_account_id: z.string().uuid(),
      name: z.string().trim().min(1).max(100),
      rules: z.array(z.object({
        field: z.enum(['subject', 'from', 'to', 'cc', 'body']),
        op: z.enum(['contains', 'is', 'matches', 'not_contains']),
        value: z.string().trim().min(1).max(500),
      })).min(1).max(10),
      action: z.enum(['move', 'copy', 'redirect', 'discard', 'mark_read', 'keep']),
      action_value: z.string().trim().max(300).nullish(),
      enabled: z.boolean().default(true),
    }).parse(req.body);
    if (['move', 'copy', 'redirect'].includes(body.action) && !body.action_value) throw badRequest('This filter action needs a folder or destination');
    const mailbox = await mailboxAccess(req, body.mail_account_id);
    const res = await query<{ id: string }>(
      'INSERT INTO mail_filters (mail_account_id, account_id, name, rules, action, action_value, enabled) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
      [mailbox.id, mailbox.account_id, body.name, JSON.stringify(body.rules), body.action, body.action_value ?? null, body.enabled],
    );
    const applied = await sieveSafe(mailbox.id);
    if (!applied.synced) {
      await query('DELETE FROM mail_filters WHERE id = $1', [res.rows[0]!.id]).catch(() => undefined);
      throw badRequest(applied.error ?? 'The mail server rejected that filter');
    }
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'mail.filter_create', targetType: 'mail_filter', targetId: res.rows[0]!.id, accountId: mailbox.account_id, metadata: { name: body.name, action: body.action } });
    return reply.code(201).send({ ok: true, data: { id: res.rows[0]!.id, applied } });
  });

  app.patch<{ Params: { id: string }; Body: { name?: string; rules?: unknown; action?: string; action_value?: string | null; enabled?: boolean } }>('/api/v1/mail/filters/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const rec = await query<{ id: string; mail_account_id: string; account_id: string; name: string; rules: unknown; action: string; action_value: string | null; enabled: boolean }>(
      'SELECT f.id, f.mail_account_id, f.account_id, f.name, f.rules, f.action, f.action_value, f.enabled FROM mail_filters f WHERE f.id = $1',
      [req.params.id],
    );
    const filter = rec.rows[0];
    if (!filter) throw notFound('Filter');
    await resolveAccount(req, filter.account_id);
    const body = z.object({
      name: z.string().trim().min(1).max(100).optional(),
      rules: z.array(z.object({
        field: z.enum(['subject', 'from', 'to', 'cc', 'body']),
        op: z.enum(['contains', 'is', 'matches', 'not_contains']),
        value: z.string().trim().min(1).max(500),
      })).min(1).max(10).optional(),
      action: z.enum(['move', 'copy', 'redirect', 'discard', 'mark_read', 'keep']).optional(),
      action_value: z.string().trim().max(300).nullish(),
      enabled: z.boolean().optional(),
    }).parse(req.body ?? {});
    await query(
      `UPDATE mail_filters SET name = $2, rules = $3, action = $4, action_value = $5, enabled = $6 WHERE id = $1`,
      [filter.id, body.name ?? filter.name, JSON.stringify(body.rules ?? filter.rules), body.action ?? filter.action, body.action_value === undefined ? filter.action_value : body.action_value, body.enabled ?? filter.enabled],
    );
    const applied = await sieveSafe(filter.mail_account_id);
    if (!applied.synced) {
      await query('UPDATE mail_filters SET name = $2, rules = $3, action = $4, action_value = $5, enabled = $6 WHERE id = $1', [filter.id, filter.name, JSON.stringify(filter.rules), filter.action, filter.action_value, filter.enabled]).catch(() => undefined);
      throw badRequest(applied.error ?? 'The mail server rejected that filter');
    }
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'mail.filter_update', targetType: 'mail_filter', targetId: filter.id, accountId: filter.account_id });
    return reply.send({ ok: true, data: { updated: true, applied } });
  });

  app.delete<{ Params: { id: string } }>('/api/v1/mail/filters/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const rec = await query<{ id: string; mail_account_id: string; account_id: string; name: string; rules: unknown; action: string; action_value: string | null; enabled: boolean }>(
      'SELECT id, mail_account_id, account_id, name, rules, action, action_value, enabled FROM mail_filters WHERE id = $1',
      [req.params.id],
    );
    const filter = rec.rows[0];
    if (!filter) throw notFound('Filter');
    await resolveAccount(req, filter.account_id);
    await query('DELETE FROM mail_filters WHERE id = $1', [filter.id]);
    const applied = await sieveSafe(filter.mail_account_id);
    if (!applied.synced) {
      await query('INSERT INTO mail_filters (id, mail_account_id, account_id, name, rules, action, action_value, enabled) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [filter.id, filter.mail_account_id, filter.account_id, filter.name, JSON.stringify(filter.rules), filter.action, filter.action_value, filter.enabled]).catch(() => undefined);
      throw badRequest(applied.error ?? 'The mail server rejected the filter removal');
    }
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'mail.filter_delete', targetType: 'mail_filter', targetId: filter.id, accountId: filter.account_id });
    return reply.send({ ok: true, data: { deleted: true, applied } });
  });

  app.get<{ Querystring: { mail_domain_id: string } }>('/api/v1/mail/lists', async (req, reply) => {
    const domain = await mailDomainAccess(req, req.query.mail_domain_id);
    const rows = await query('SELECT id, name, address, members, enabled, created_at FROM mailing_lists WHERE mail_domain_id = $1 ORDER BY created_at', [domain.id]);
    return reply.send({ ok: true, data: { items: rows.rows } });
  });

  app.post<{ Body: { mail_domain_id: string; name: string; address: string; members: string[] } }>('/api/v1/mail/lists', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({
      mail_domain_id: z.string().uuid(),
      name: z.string().trim().min(1).max(100),
      address: z.string().trim().email().max(254),
      members: z.array(z.string().trim().email().max(254)).min(1).max(100),
    }).parse(req.body);
    const domain = await mailDomainAccess(req, body.mail_domain_id);
    if (!body.address.toLowerCase().endsWith(`@${domain.domain}`)) throw badRequest('List address must belong to this mail domain');
    const existing = await query('SELECT 1 FROM mailing_lists WHERE mail_domain_id = $1 AND address = $2', [domain.id, body.address]);
    if (existing.rowCount) throw conflict('That mailing list already exists');
    const members = [...new Set(body.members.map((m) => m.toLowerCase()))];
    const res = await query<{ id: string }>(
      'INSERT INTO mailing_lists (account_id, mail_domain_id, name, address, members) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [domain.account_id, domain.id, body.name, body.address.toLowerCase(), members],
    );
    const sync = await syncSafe(domain.id);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'mail.list_create', targetType: 'mailing_list', targetId: res.rows[0]!.id, accountId: domain.account_id, metadata: { address: body.address, members: members.length } });
    return reply.code(201).send({ ok: true, data: { id: res.rows[0]!.id, sync } });
  });

  app.patch<{ Params: { id: string }; Body: { name?: string; members?: string[]; enabled?: boolean } }>('/api/v1/mail/lists/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const rec = await query<{ id: string; mail_domain_id: string; account_id: string }>('SELECT id, mail_domain_id, account_id FROM mailing_lists WHERE id = $1', [req.params.id]);
    const list = rec.rows[0];
    if (!list) throw notFound('Mailing list');
    await resolveAccount(req, list.account_id);
    const body = z.object({
      name: z.string().trim().min(1).max(100).optional(),
      members: z.array(z.string().trim().email().max(254)).min(1).max(100).optional(),
      enabled: z.boolean().optional(),
    }).parse(req.body ?? {});
    await query(
      'UPDATE mailing_lists SET name = COALESCE($2,name), members = COALESCE($3,members), enabled = COALESCE($4,enabled) WHERE id = $1',
      [list.id, body.name ?? null, body.members ? [...new Set(body.members.map((m) => m.toLowerCase()))] : null, body.enabled ?? null],
    );
    const sync = await syncSafe(list.mail_domain_id);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'mail.list_update', targetType: 'mailing_list', targetId: list.id, accountId: list.account_id });
    return reply.send({ ok: true, data: { updated: true, sync } });
  });

  app.delete<{ Params: { id: string } }>('/api/v1/mail/lists/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const rec = await query<{ id: string; mail_domain_id: string; account_id: string }>('SELECT id, mail_domain_id, account_id FROM mailing_lists WHERE id = $1', [req.params.id]);
    const list = rec.rows[0];
    if (!list) throw notFound('Mailing list');
    await resolveAccount(req, list.account_id);
    await query('DELETE FROM mailing_lists WHERE id = $1', [list.id]);
    const sync = await syncSafe(list.mail_domain_id);
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'mail.list_delete', targetType: 'mailing_list', targetId: list.id, accountId: list.account_id });
    return reply.send({ ok: true, data: { deleted: true, sync } });
  });

  app.get<{ Querystring: { node_id?: string; account_id?: string } }>('/api/v1/mail/queue', async (req, reply) => {
    const actor = requireRole(req, 'admin');
    let nodeId = req.query.node_id;
    if (!nodeId) {
      if (req.query.account_id) {
        const account = await resolveAccount(req, req.query.account_id);
        nodeId = account.node_id;
      } else if (actor.role === 'admin') {
        const node = await query<{ id: string }>("SELECT id FROM nodes WHERE 'mail' = ANY(roles) ORDER BY is_default DESC LIMIT 1");
        nodeId = node.rows[0]?.id;
      }
    }
    if (!nodeId || (actor.role !== 'admin' && actor.role !== 'reseller')) throw badRequest('node_id is required');
    const node = await getAgentNode(nodeId);
    const data = await agentCall(node, 'mail.queue.list', {}, { timeoutMs: 20_000 });
    return reply.send({ ok: true, data: { node_id: nodeId, ...(data as object) } });
  });

  app.post<{ Body: { node_id: string; action: string; confirm?: string } }>('/api/v1/mail/queue/action', async (req, reply) => {
    const actor = requireRole(req, 'admin');
    const body = z.object({ node_id: z.string().uuid(), action: z.enum(['flush', 'requeue', 'delete_all']), confirm: z.string().optional() }).parse(req.body);
    const node = await getAgentNode(body.node_id);
    const data = await agentCall(node, 'mail.queue.action', body, { timeoutMs: 60_000 });
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: `mail.queue_${body.action}`, targetType: 'mail_queue', targetId: body.node_id, nodeId: body.node_id });
    return reply.send({ ok: true, data });
  });

  app.post<{ Body: { account_id?: string; domain: string; selector?: string } }>('/api/v1/mail/dkim', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({ account_id: z.string().uuid().optional(), domain: domainSchema, selector: z.string().max(63).optional() }).parse(req.body);
    const account = await resolveAccount(req, body.account_id ?? null);
    const node = await getAgentNode(account.node_id);
    const selector = body.selector ?? 'default';
    const result = await agentCall<{ record_name: string; record_value: string }>(node, 'mail.dkim.generate', { domain: body.domain, selector }, { timeoutMs: 30_000 });
    const zone = await query<{ id: string }>('SELECT id FROM dns_zones WHERE name = $1', [body.domain]);
    if (zone.rows[0]) {
      await query("INSERT INTO dns_records (zone_id, name, type, content) VALUES ($1,$2,'TXT',$3)", [zone.rows[0].id, result.record_name, result.record_value]);
    }
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'mail.dkim_generate', targetType: 'domain', targetId: body.domain, accountId: account.id, nodeId: account.node_id });
    return reply.send({ ok: true, data: { ...result, dns_record_added: Boolean(zone.rows[0]), selector } });
  });

  app.get<{ Querystring: { domain: string } }>('/api/v1/mail/deliverability', async (req, reply) => {
    auth(req);
    const domain = domainSchema.parse(req.query.domain);
    const resolver = new Resolver({ timeout: 4000, tries: 2 });
    resolver.setServers(['1.1.1.1', '8.8.8.8']);
    async function txt(name: string): Promise<string[]> {
      try {
        const result = await resolver.resolveTxt(name);
        return result.map((r) => r.join(''));
      } catch {
        return [];
      }
    }
    const root = await txt(domain);
    const dmarc = await txt(`_dmarc.${domain}`);
    const spf = root.find((t) => t.toLowerCase().startsWith('v=spf1')) ?? null;
    const dmarcRecord = dmarc.find((t) => t.toLowerCase().startsWith('v=dmarc1')) ?? null;
    let mx: Array<{ exchange: string; priority: number }> = [];
    try {
      mx = await resolver.resolveMx(domain);
    } catch {
      mx = [];
    }
    return reply.send({
      ok: true,
      data: {
        domain,
        spf: { present: Boolean(spf), record: spf },
        dmarc: { present: Boolean(dmarcRecord), record: dmarcRecord },
        mx: { present: mx.length > 0, records: mx },
        score: (spf ? 34 : 0) + (dmarcRecord ? 33 : 0) + (mx.length ? 33 : 0),
      },
    });
  });
}
