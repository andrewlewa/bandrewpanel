import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { query } from '../db.js';
import { getBranding } from '../lib/settings.js';
import { env } from '../env.js';

export async function publicRoutes(app: FastifyInstance): Promise<void> {
  app.get('/healthz', async (_req, reply) => {
    let db = false;
    try {
      await query('SELECT 1');
      db = true;
    } catch {
      db = false;
    }
    const healthy = db;
    return reply.code(healthy ? 200 : 503).send({ ok: healthy, data: { status: healthy ? 'healthy' : 'degraded', database: db, version: '1.0.0', node: env.NODE_ENV } });
  });

  app.get('/api/v1/public/branding', async (_req, reply) => {
    return reply.send({ ok: true, data: await getBranding() });
  });

  app.get('/api/v1/public/meta', async (_req, reply) => {
    return reply.send({
      ok: true,
      data: {
        panel: 'BPanel',
        version: '1.0.0',
        api: 'v1',
        locale: 'en',
        time: new Date().toISOString(),
        features: { registration: false, password_reset: false, demo: false },
      },
    });
  });

  app.post<{ Body: { email: string } }>('/api/v1/public/password-reset', async (_req, reply) => {
    z.object({ email: z.string().email() }).parse(_req.body);
    // Always return the same response to avoid account enumeration. Delivery requires SMTP.
    return reply.send({ ok: true, data: { accepted: true } });
  });
}
