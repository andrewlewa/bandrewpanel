import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { query } from '../db.js';
import { clientIp, requireRole } from '../lib/acl.js';
import { allSettings, setSetting, invalidateBranding, getSetting } from '../lib/settings.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest } from '../lib/errors.js';
import { env } from '../env.js';

const ALLOWED_PREFIXES = ['branding.', 'security.', 'updates.', 'mail.', 'backup.', 'dns.', 'ssl.', 'server.'];
const ALLOWED_KEYS = new Set([
  'branding.panel_name', 'branding.accent', 'branding.support_url', 'branding.logo_url', 'branding.footer_text',
  'security.password_min_length', 'security.session_hours', 'security.idle_minutes', 'security.max_login_attempts', 'security.lockout_minutes',
  'updates.channel', 'updates.auto', 'mail.default_quota_mb', 'backup.retention_days', 'server.profile',
  'dns.ns1', 'dns.ns2', 'dns.public_ip', 'ssl.acme_email',
]);

export async function settingsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/settings', async (req, reply) => {
    requireRole(req, 'admin');
    const settings = await allSettings();
    return reply.send({ ok: true, data: { settings } });
  });

  app.patch<{ Body: Record<string, unknown> }>('/api/v1/settings', async (req, reply) => {
    const actor = requireRole(req, 'admin');
    const body = z.record(z.string().max(80), z.unknown()).parse(req.body);
    const entries = Object.entries(body);
    if (!entries.length) throw badRequest('No settings were provided');
    for (const [key, value] of entries) {
      if (!ALLOWED_PREFIXES.some((p) => key.startsWith(p)) || !ALLOWED_KEYS.has(key)) throw badRequest(`Setting ${key} cannot be changed here`);
      const serialized = JSON.stringify(value);
      if (serialized.length > 10_000) throw badRequest(`Setting ${key} is too large`);
    }
    for (const [key, value] of entries) await setSetting(key, value, actor.userId);
    invalidateBranding();
    await writeAudit({ actorId: actor.userId, actorIp: clientIp(req), action: 'settings.update', targetType: 'settings', metadata: { keys: entries.map(([k]) => k) } });
    return reply.send({ ok: true, data: { settings: await allSettings() } });
  });

  app.get('/api/v1/settings/server', async (req, reply) => {
    requireRole(req, 'admin');
    const nodes = await query<{ total: string; online: string }>("SELECT count(*)::text AS total, count(*) FILTER (WHERE status = 'online')::text AS online FROM nodes");
    const accounts = await query<{ count: string }>("SELECT count(*)::text AS count FROM accounts WHERE status <> 'terminated'");
    return reply.send({
      ok: true,
      data: {
        panel_version: '1.0.0',
        environment: env.NODE_ENV,
        public_url: env.PUBLIC_URL,
        time: new Date().toISOString(),
        node_count: Number(nodes.rows[0]?.total ?? 0),
        nodes_online: Number(nodes.rows[0]?.online ?? 0),
        accounts: Number(accounts.rows[0]?.count ?? 0),
        database: 'PostgreSQL',
        session_hours: await getSetting('security.session_hours'),
        idle_minutes: await getSetting('security.idle_minutes'),
      },
    });
  });

  app.get('/api/v1/settings/features', async (req, reply) => {
    requireRole(req, 'admin');
    const res = await query('SELECT * FROM feature_lists ORDER BY name');
    return reply.send({ ok: true, data: { items: res.rows } });
  });
}
