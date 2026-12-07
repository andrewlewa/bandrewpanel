import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { domainSchema } from '@bpanel/shared';
import { query, tx } from '../db.js';
import { auth, clientIp, requireRole, resolveAccount } from '../lib/acl.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, conflict, notFound, unprocessable } from '../lib/errors.js';
import { agentCall, getAgentNode } from '../lib/agent.js';
import { syncZone } from '../lib/provision.js';
import { getSetting } from '../lib/settings.js';
import { choosePhpVersion, phpVersionsForNode } from '../lib/php.js';

const createDomainSchema = z.object({
  account_id: z.string().uuid().optional(),
  name: domainSchema,
  type: z.enum(['addon', 'subdomain', 'alias', 'parked']).default('addon'),
  php_version: z.string().regex(/^\d+\.\d+$/).optional(),
  create_dns: z.boolean().default(true),
});

type DomainContext = {
  id: string;
  account_id: string;
  name: string;
  docroot: string;
  type: string;
  ssl_status: string;
  php_version: string | null;
  settings: Record<string, unknown>;
  node_id: string;
  username: string;
  home_dir: string;
};

const errorPageSchema = z.string().max(131_072);
const PHP_EXTENSION_PACKAGES = [
  'apcu', 'bcmath', 'gd', 'gmp', 'igbinary', 'imagick', 'intl', 'ldap',
  'memcached', 'mongodb', 'msgpack', 'redis', 'soap', 'sodium', 'ssh2', 'xsl', 'zip',
] as const;
const PHP_INI_KEYS = [
  'memory_limit', 'upload_max_filesize', 'post_max_size', 'max_execution_time',
  'max_input_time', 'max_input_vars', 'max_file_uploads', 'max_input_nesting_level',
  'error_reporting', 'default_charset', 'date.timezone', 'session.gc_maxlifetime',
  'session.cookie_httponly', 'session.use_strict_mode', 'opcache.enable',
  'opcache.memory_consumption', 'opcache.interned_strings_buffer',
  'opcache.max_accelerated_files', 'opcache.validate_timestamps', 'opcache.revalidate_freq',
  'short_open_tag', 'allow_url_fopen', 'expose_php', 'zlib.output_compression',
  'realpath_cache_size', 'realpath_cache_ttl',
] as const;
const safePhpValue = z.string().max(120).refine((value) => value.length > 0 && /^[A-Za-z0-9 ._+:/&|~*-]+$/.test(value), 'Invalid PHP value');
const siteSettingsSchema = z.object({
  error_pages: z.record(z.string().regex(/^(400|401|403|404|405|410|429|500|502|503|504)$/), errorPageSchema).optional(),
  mime_types: z.array(z.object({ ext: z.string().trim().min(1).max(20), mime: z.string().trim().min(3).max(120) })).max(100).optional(),
  hotlink: z.object({
    enabled: z.boolean(),
    extensions: z.array(z.string().trim().min(1).max(20)).max(30).default([]),
    allow_empty_referer: z.boolean().default(true),
  }).optional(),
  leech: z.object({ enabled: z.boolean(), max_connections: z.number().int().min(1).max(1000).default(20) }).optional(),
  index_files: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
  php_ini: z.record(z.string().max(64), safePhpValue).refine((values) => Object.keys(values).every((key) => (PHP_INI_KEYS as readonly string[]).includes(key)), 'Unsupported PHP directive').optional(),
  force_https: z.boolean().optional(),
  access: z.object({
    mode: z.enum(['allow', 'deny']),
    addresses: z.array(z.string().trim().min(1).max(64)).max(100),
  }).nullable().optional(),
  headers: z.array(z.object({
    name: z.string().trim().regex(/^[A-Za-z0-9-]{1,64}$/, 'Header name is invalid'),
    value: z.string().max(500).refine((value) => !/[\r\n\0]/.test(value), 'Header value cannot contain control characters'),
  })).max(30).optional(),
});

async function domainContext(req: Parameters<typeof resolveAccount>[0], id: string): Promise<DomainContext> {
  const res = await query<DomainContext>(
    `SELECT d.id, d.account_id, d.name, d.docroot, d.type, d.ssl_status, d.php_version, d.settings,
            a.node_id, a.username, a.home_dir
     FROM domains d JOIN accounts a ON a.id = d.account_id WHERE d.id = $1`,
    [id],
  );
  const row = res.rows[0];
  if (!row) throw notFound('Domain');
  await resolveAccount(req, row.account_id);
  return row;
}

function htaccessRelativePath(domain: DomainContext): string {
  if (domain.docroot === domain.home_dir) return '.htaccess';
  if (domain.docroot.startsWith(`${domain.home_dir}/`)) {
    return `${domain.docroot.slice(domain.home_dir.length + 1)}/.htaccess`;
  }
  return 'public_html/.htaccess';
}

async function syncDomainExtras(domain: DomainContext): Promise<unknown> {
  const [redirects, privacy] = await Promise.all([
    query<{ path: string; target: string; code: number }>(
      'SELECT path, target, status_code AS code FROM redirects WHERE domain_id = $1 ORDER BY created_at',
      [domain.id],
    ),
    query<{ path: string; username: string; hash: string }>(
      'SELECT path, username, password_hash AS hash FROM directory_privacy WHERE account_id = $1 ORDER BY created_at',
      [domain.account_id],
    ),
  ]);
  const s = domain.settings ?? {};
  const config = {
    redirects: redirects.rows,
    privacy: privacy.rows,
    errors: s.error_pages ?? {},
    mime_types: s.mime_types ?? [],
    hotlink: s.hotlink ?? { enabled: false, extensions: [], allow_empty_referer: true },
    leech: s.leech ?? { enabled: false, max_connections: 20 },
    index_files: s.index_files ?? [],
    php_ini: s.php_ini ?? {},
    force_https: Boolean(s.force_https),
    access: s.access ?? null,
    headers: s.headers ?? [],
  };
  const node = await getAgentNode(domain.node_id);
  return agentCall(node, 'sites.extras.sync', { domain: domain.name, config }, { timeoutMs: 90_000 });
}

async function addDefaultRecords(zoneId: string, name: string, address: string): Promise<void> {
  const records: Array<[string, string, string, number | null]> = [
    ['@', 'A', address, null],
    ['www', 'A', address, null],
    ['@', 'MX', `mail.${name}`, 10],
    ['mail', 'A', address, null],
    ['@', 'TXT', 'v=spf1 a mx ~all', null],
    ['_dmarc', 'TXT', `v=DMARC1; p=none; rua=mailto:postmaster@${name}`, null],
  ];
  for (const [rname, type, content, priority] of records) {
    await query('INSERT INTO dns_records (zone_id, name, type, content, priority) VALUES ($1,$2,$3,$4,$5)', [zoneId, rname, type, content, priority]);
  }
}

export async function domainRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { account_id?: string; q?: string } }>('/api/v1/domains', async (req, reply) => {
    const actor = auth(req);
    let accountIds: string[];
    if (req.query.account_id) {
      const account = await resolveAccount(req, req.query.account_id);
      accountIds = [account.id];
    } else if (actor.role === 'admin') {
      const rows = await query<{ id: string }>('SELECT id FROM accounts');
      accountIds = rows.rows.map((r) => r.id);
    } else if (actor.role === 'reseller') {
      const rows = await query<{ id: string }>('SELECT id FROM accounts a WHERE a.reseller_id = $1 OR a.user_id = $1', [actor.userId]);
      accountIds = rows.rows.map((r) => r.id);
    } else {
      const account = await resolveAccount(req, null);
      accountIds = [account.id];
    }
    if (!accountIds.length) return reply.send({ ok: true, data: { items: [] } });
    const res = await query(
      `SELECT d.*, a.username AS account_username, a.node_id FROM domains d JOIN accounts a ON a.id = d.account_id
       WHERE d.account_id = ANY($1::uuid[]) ORDER BY d.created_at DESC`,
      [accountIds],
    );
    const items = res.rows.map((d) => ({
      ...d,
      url: d.ssl_status === 'active' ? `https://${d.name}` : `http://${d.name}`,
    }));
    return reply.send({ ok: true, data: { items } });
  });

  app.get<{ Params: { id: string } }>('/api/v1/domains/:id', async (req, reply) => {
    const res = await query('SELECT d.*, a.username AS account_username FROM domains d JOIN accounts a ON a.id = d.account_id WHERE d.id = $1', [req.params.id]);
    const domain = res.rows[0];
    if (!domain) throw notFound('Domain');
    await resolveAccount(req, String(domain.account_id));
    return reply.send({ ok: true, data: domain });
  });

  app.post<{ Body: z.infer<typeof createDomainSchema> }>('/api/v1/domains', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = createDomainSchema.parse(req.body);
    const account = await resolveAccount(req, body.account_id);
    if (account.status !== 'active') throw badRequest('The hosting account must be active first');
    const limits = await query<{ max_domains: number; max_subdomains: number }>('SELECT max_domains, max_subdomains FROM packages WHERE id = $1', [account.package_id]);
    const current = await query<{ count: string }>('SELECT count(*)::text AS count FROM domains WHERE account_id = $1', [account.id]);
    const limit = body.type === 'subdomain' ? (limits.rows[0]?.max_subdomains ?? 10) : (limits.rows[0]?.max_domains ?? 1);
    if (Number(current.rows[0]?.count ?? 0) >= limit) throw unprocessable('Domain limit reached for this package');
    const existing = await query('SELECT 1 FROM domains WHERE name = $1', [body.name]);
    if (existing.rowCount) throw conflict('That domain is already managed by BPanel');

    const home = String(account.home_dir);
    const sub = body.name.split('.')[0] ?? body.name;
    const docroot = body.type === 'subdomain' ? `${home}/public_html/${sub}` : `${home}/domains/${body.name}`;
    const phpVersion = choosePhpVersion(
      body.php_version ?? (typeof account.php_version === 'string' ? account.php_version : null),
      null,
      await phpVersionsForNode(account.node_id),
    );
    if (!phpVersion) throw badRequest('No PHP-FPM version is installed on this node');
    const domainRow = await tx(async (client) => {
      const res = await client.query<{ id: string }>(
        `INSERT INTO domains (account_id, name, type, docroot, php_version) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [account.id, body.name, body.type, docroot, phpVersion],
      );
      return res.rows[0]!.id;
    });

    try {
      const node = await getAgentNode(account.node_id);
      await agentCall(node, 'sites.create', {
        username: account.username,
        domain: body.name,
        docroot,
        kind: 'php',
        php_version: phpVersion,
        force_https: false,
      }, { timeoutMs: 90_000 });
      if (body.create_dns) {
        const zone = await query<{ id: string }>('INSERT INTO dns_zones (account_id, name, kind) VALUES ($1,$2,$3) ON CONFLICT (name) DO NOTHING RETURNING id', [account.id, body.name, 'primary']);
        if (zone.rows[0]) {
          const publicHost = String((await getSetting<string>('dns.public_ip').catch(() => '')) ?? '').trim();
          await addDefaultRecords(zone.rows[0].id, body.name, publicHost || String(account.ip ?? '127.0.0.1'));
          await syncZone(zone.rows[0].id).catch(() => undefined);
        }
      }
      await query('UPDATE domains SET ssl_status = $2 WHERE id = $1', [domainRow, 'none']);
      await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'domain.create', targetType: 'domain', targetId: domainRow, accountId: account.id, nodeId: account.node_id, metadata: { name: body.name, type: body.type } });
      return reply.code(201).send({ ok: true, data: { id: domainRow, domain: body.name, docroot } });
    } catch (err) {
      await query('DELETE FROM domains WHERE id = $1', [domainRow]).catch(() => undefined);
      throw err;
    }
  });

  app.delete<{ Params: { id: string }; Querystring: { keep_dns?: string; keep_files?: string } }>('/api/v1/domains/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const res = await query<{ id: string; account_id: string; name: string; type: string; node_id: string; username: string }>(
      'SELECT d.id, d.account_id, d.name, d.type, a.node_id, a.username FROM domains d JOIN accounts a ON a.id = d.account_id WHERE d.id = $1',
      [req.params.id],
    );
    const domain = res.rows[0];
    if (!domain) throw notFound('Domain');
    const account = await resolveAccount(req, domain.account_id);
    if (domain.type === 'primary') throw badRequest('The primary domain cannot be removed. Rename or terminate the account instead.');
    const node = await getAgentNode(account.node_id);
    await agentCall(node, 'sites.delete', { domain: domain.name }, { timeoutMs: 60_000 });
    await query('DELETE FROM domains WHERE id = $1', [req.params.id]);
    if (req.query.keep_dns !== '1') {
      await query('DELETE FROM dns_zones WHERE account_id = $1 AND name = $2', [account.id, domain.name]).catch(() => undefined);
    }
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'domain.delete', targetType: 'domain', targetId: domain.id, accountId: account.id, nodeId: account.node_id, metadata: { name: domain.name } });
    return reply.send({ ok: true, data: { deleted: true } });
  });

  app.patch<{ Params: { id: string }; Body: { php_version?: string; redirect_to?: string | null } }>('/api/v1/domains/:id', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const body = z.object({ php_version: z.string().regex(/^\d+\.\d+$/).optional(), redirect_to: z.string().max(500).nullable().optional() }).parse(req.body ?? {});
    const res = await query<{ id: string; account_id: string; name: string; node_id: string; username: string }>(
      'SELECT d.id, d.account_id, d.name, a.node_id, a.username FROM domains d JOIN accounts a ON a.id = d.account_id WHERE d.id = $1',
      [req.params.id],
    );
    const domain = res.rows[0];
    if (!domain) throw notFound('Domain');
    const account = await resolveAccount(req, domain.account_id);
    const node = await getAgentNode(account.node_id);
    if (body.php_version) {
      const phpVersion = choosePhpVersion(body.php_version, null, await phpVersionsForNode(account.node_id));
      if (!phpVersion) throw badRequest('No PHP-FPM version is installed on this node');
      await query('UPDATE domains SET php_version = $2 WHERE id = $1', [domain.id, phpVersion]);
      await agentCall(node, 'sites.php_version', { domain: domain.name, php_version: phpVersion }, { timeoutMs: 90_000 });
      await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'domain.php_version', targetType: 'domain', targetId: domain.id, accountId: account.id, nodeId: account.node_id, metadata: { php_version: phpVersion } });
    }
    if (body.redirect_to !== undefined) {
      if (body.redirect_to) {
        await agentCall(node, 'sites.create', { username: domain.username, domain: domain.name, docroot: `${account.home_dir}/public_html`, kind: 'redirect', redirect_to: body.redirect_to, redirect_code: 301 }, { timeoutMs: 60_000 });
      }
      await query('UPDATE domains SET redirect_to = $2, redirect_code = $3 WHERE id = $1', [domain.id, body.redirect_to, body.redirect_to ? 301 : null]);
    }
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'domain.update', targetType: 'domain', targetId: domain.id, accountId: account.id, metadata: body });
    return reply.send({ ok: true, data: { updated: true } });
  });

  app.get<{ Params: { id: string } }>('/api/v1/domains/:id/settings', async (req, reply) => {
    const domain = await domainContext(req, req.params.id);
    const [redirects, privacy] = await Promise.all([
      query('SELECT id, path, target, status_code, created_at FROM redirects WHERE domain_id = $1 ORDER BY created_at', [domain.id]),
      query('SELECT id, path, username, created_at FROM directory_privacy WHERE account_id = $1 ORDER BY created_at', [domain.account_id]),
    ]);
    return reply.send({
      ok: true,
      data: {
        domain: { id: domain.id, name: domain.name, docroot: domain.docroot, type: domain.type, ssl_status: domain.ssl_status },
        settings: domain.settings ?? {},
        redirects: redirects.rows,
        privacy: privacy.rows,
      },
    });
  });

  app.patch<{ Params: { id: string }; Body: unknown }>('/api/v1/domains/:id/settings', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const domain = await domainContext(req, req.params.id);
    const body = siteSettingsSchema.parse(req.body ?? {});
    const previous = domain.settings ?? {};
    const next = { ...previous, ...body };
    if (body.force_https && domain.ssl_status !== 'active') throw badRequest('Install an SSL certificate before forcing HTTPS');
    await query('UPDATE domains SET settings = $2, synced_at = now() WHERE id = $1', [domain.id, JSON.stringify(next)]);
    const updated = { ...domain, settings: next };
    try {
      await syncDomainExtras(updated);
    } catch (err) {
      await query('UPDATE domains SET settings = $2 WHERE id = $1', [domain.id, JSON.stringify(previous)]).catch(() => undefined);
      throw err;
    }
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'domain.settings', targetType: 'domain', targetId: domain.id, accountId: domain.account_id, nodeId: domain.node_id, metadata: { keys: Object.keys(body) } });
    return reply.send({ ok: true, data: { settings: next } });
  });

  app.get<{ Params: { id: string } }>('/api/v1/domains/:id/htaccess', async (req, reply) => {
    requireRole(req, 'admin', 'reseller', 'client');
    const domain = await domainContext(req, req.params.id);
    await resolveAccount(req, domain.account_id);
    const node = await getAgentNode(domain.node_id);
    const path = htaccessRelativePath(domain);
    try {
      const data = await agentCall<{ content: string }>(node, 'files.read', { username: domain.username, path }, { timeoutMs: 30_000 });
      return reply.send({ ok: true, data: { path, content: data.content, exists: true } });
    } catch (err) {
      const details = err as { details?: { code?: string } };
      if (details.details?.code === 'not_found' || details.details?.code === 'not_found_file') {
        return reply.send({ ok: true, data: { path, content: '', exists: false } });
      }
      throw err;
    }
  });

  app.get<{ Params: { id: string } }>('/api/v1/domains/:id/htaccess/report', async (req, reply) => {
    requireRole(req, 'admin', 'reseller', 'client');
    const domain = await domainContext(req, req.params.id);
    await resolveAccount(req, domain.account_id);
    const node = await getAgentNode(domain.node_id);
    const data = await agentCall(node, 'sites.htaccess.report', { domain: domain.name }, { timeoutMs: 30_000 });
    return reply.send({ ok: true, data });
  });

  app.put<{ Params: { id: string }; Body: { content: string } }>('/api/v1/domains/:id/htaccess', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const domain = await domainContext(req, req.params.id);
    await resolveAccount(req, domain.account_id);
    const body = z.object({ content: z.string().max(131_072) }).parse(req.body ?? {});
    const node = await getAgentNode(domain.node_id);
    const path = htaccessRelativePath(domain);
    let data: unknown;
    try {
      data = await agentCall(node, 'files.write', { username: domain.username, path, content: body.content }, { timeoutMs: 60_000 });
    } catch (err) {
      const details = (err as { details?: { code?: string }; message?: string }).details;
      if (details?.code === 'invalid_htaccess') {
        throw badRequest((err as Error).message.replace(/^.*?: /, ''));
      }
      throw err;
    }
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'domain.htaccess_save', targetType: 'domain', targetId: domain.id, accountId: domain.account_id, nodeId: domain.node_id, metadata: { path, bytes: body.content.length } });
    return reply.send({ ok: true, data });
  });

  app.post<{ Params: { id: string }; Body: { extension: string } }>('/api/v1/domains/:id/php/extensions/install', async (req, reply) => {
    const actor = requireRole(req, 'admin');
    const domain = await domainContext(req, req.params.id);
    if (!domain.php_version) throw badRequest('This website does not use PHP');
    const body = z.object({ extension: z.enum(PHP_EXTENSION_PACKAGES) }).parse(req.body ?? {});
    const packageName = `lsphp${domain.php_version.replace('.', '')}-${body.extension}`;
    const node = await getAgentNode(domain.node_id);
    await agentCall(node, 'system.packages.install', { packages: [packageName] }, { timeoutMs: 600_000 });
    try {
      await agentCall(node, 'system.services.action', { service: 'lshttpd', action: 'restart' }, { timeoutMs: 90_000 });
    } catch {
      await agentCall(node, 'system.services.action', { service: `php${domain.php_version}-fpm`, action: 'restart' }, { timeoutMs: 90_000 });
    }
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'domain.php_extension_install', targetType: 'domain', targetId: domain.id, accountId: domain.account_id, nodeId: domain.node_id, metadata: { package: packageName } });
    return reply.send({ ok: true, data: { installed: packageName, extension: body.extension } });
  });

  app.post<{ Params: { id: string }; Body: { path: string; target: string; code?: number } }>('/api/v1/domains/:id/redirects', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const domain = await domainContext(req, req.params.id);
    const body = z.object({
      path: z.string().trim().min(1).max(200).regex(/^\/[A-Za-z0-9._~%+/-]*$/, 'Path must start with / and contain only URL-safe characters'),
      target: z.string().trim().min(1).max(500).refine((v) => v.startsWith('/') || /^https?:\/\/[^\s;{}]+$/i.test(v), 'Target must be an absolute URL or a path'),
      code: z.union([z.literal(301), z.literal(302), z.literal(307), z.literal(308)]).default(301),
    }).parse(req.body);
    const duplicate = await query('SELECT 1 FROM redirects WHERE domain_id = $1 AND path = $2', [domain.id, body.path]);
    if (duplicate.rowCount) throw conflict('A redirect for that path already exists');
    const res = await query<{ id: string }>('INSERT INTO redirects (account_id, domain_id, path, target, status_code) VALUES ($1,$2,$3,$4,$5) RETURNING id', [domain.account_id, domain.id, body.path, body.target, body.code]);
    try {
      await syncDomainExtras(domain);
    } catch (err) {
      await query('DELETE FROM redirects WHERE id = $1', [res.rows[0]!.id]).catch(() => undefined);
      throw err;
    }
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'domain.redirect_create', targetType: 'domain', targetId: domain.id, accountId: domain.account_id, nodeId: domain.node_id, metadata: body });
    return reply.code(201).send({ ok: true, data: { id: res.rows[0]!.id, ...body } });
  });

  app.delete<{ Params: { id: string; rid: string } }>('/api/v1/domains/:id/redirects/:rid', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const domain = await domainContext(req, req.params.id);
    const rec = await query<{ id: string; path: string; target: string; status_code: number }>('SELECT id, path, target, status_code FROM redirects WHERE id = $1 AND domain_id = $2', [req.params.rid, domain.id]);
    const rule = rec.rows[0];
    if (!rule) throw notFound('Redirect');
    await query('DELETE FROM redirects WHERE id = $1', [rule.id]);
    try {
      await syncDomainExtras(domain);
    } catch (err) {
      await query('INSERT INTO redirects (id, account_id, domain_id, path, target, status_code) VALUES ($1,$2,$3,$4,$5,$6)', [rule.id, domain.account_id, domain.id, rule.path, rule.target, rule.status_code]).catch(() => undefined);
      throw err;
    }
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'domain.redirect_delete', targetType: 'domain', targetId: domain.id, accountId: domain.account_id, nodeId: domain.node_id, metadata: { path: rule.path } });
    return reply.send({ ok: true, data: { deleted: true } });
  });

  app.post<{ Params: { id: string }; Body: { path: string; username: string; password: string } }>('/api/v1/domains/:id/privacy', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const domain = await domainContext(req, req.params.id);
    const body = z.object({
      path: z.string().trim().min(1).max(200).regex(/^\/[A-Za-z0-9._~%+/-]*$/, 'Path must start with /'),
      username: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9._-]+$/, 'Username contains unsupported characters'),
      password: z.string().min(10).max(200),
    }).parse(req.body);
    const node = await getAgentNode(domain.node_id);
    const hashed = await agentCall<{ hash: string }>(node, 'system.password_hash', { password: body.password }, { timeoutMs: 15_000 });
    const previous = await query<{ id: string; password_hash: string }>('SELECT id, password_hash FROM directory_privacy WHERE account_id = $1 AND path = $2', [domain.account_id, body.path]);
    await query(
      `INSERT INTO directory_privacy (account_id, path, username, password_hash) VALUES ($1,$2,$3,$4)
       ON CONFLICT (account_id, path) DO UPDATE SET username = EXCLUDED.username, password_hash = EXCLUDED.password_hash`,
      [domain.account_id, body.path, body.username, hashed.hash],
    );
    try {
      await syncDomainExtras(domain);
    } catch (err) {
      if (previous.rows[0]) {
        await query('UPDATE directory_privacy SET username = $2, password_hash = $3 WHERE id = $1', [previous.rows[0].id, body.username, previous.rows[0].password_hash]).catch(() => undefined);
      } else {
        await query('DELETE FROM directory_privacy WHERE account_id = $1 AND path = $2', [domain.account_id, body.path]).catch(() => undefined);
      }
      throw err;
    }
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'domain.privacy_set', targetType: 'domain', targetId: domain.id, accountId: domain.account_id, nodeId: domain.node_id, metadata: { path: body.path, username: body.username } });
    return reply.code(201).send({ ok: true, data: { path: body.path, username: body.username } });
  });

  app.delete<{ Params: { id: string; pid: string } }>('/api/v1/domains/:id/privacy/:pid', async (req, reply) => {
    const actor = requireRole(req, 'admin', 'reseller', 'client');
    const domain = await domainContext(req, req.params.id);
    const rec = await query<{ id: string; path: string; username: string; password_hash: string }>('SELECT id, path, username, password_hash FROM directory_privacy WHERE id = $1 AND account_id = $2', [req.params.pid, domain.account_id]);
    const rule = rec.rows[0];
    if (!rule) throw notFound('Directory protection');
    await query('DELETE FROM directory_privacy WHERE id = $1', [rule.id]);
    try {
      await syncDomainExtras(domain);
    } catch (err) {
      await query('INSERT INTO directory_privacy (id, account_id, path, username, password_hash) VALUES ($1,$2,$3,$4,$5)', [rule.id, domain.account_id, rule.path, rule.username, rule.password_hash]).catch(() => undefined);
      throw err;
    }
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'domain.privacy_delete', targetType: 'domain', targetId: domain.id, accountId: domain.account_id, nodeId: domain.node_id, metadata: { path: rule.path } });
    return reply.send({ ok: true, data: { deleted: true } });
  });
}
