import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { env, isProd } from './env.js';
import { registerAuth } from './plugins/auth.js';
import { errorPayload } from './lib/errors.js';
import { registerRoutes } from './routes/index.js';
import { connectRedis } from './lib/redis.js';

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: isProd
      ? { level: 'info', redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'] }
      : {
          level: 'info',
          transport: { target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } },
          redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
        },
    trustProxy: true,
    bodyLimit: 2 * 1024 * 1024,
    requestIdHeader: 'x-request-id',
    disableRequestLogging: false,
  });

  await app.register(cookie, {});
  const redis = await connectRedis();
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'https:'],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'", 'wss:', 'ws:'],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
        objectSrc: ["'none'"],
      },
    },
    hsts: isProd ? { maxAge: 31_536_000, includeSubDomains: true, preload: false } : false,
    frameguard: { action: 'deny' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  });
  await app.register(rateLimit, {
    global: true,
    max: 900,
    timeWindow: '1 minute',
    allowList: (req) => req.url === '/healthz',
    keyGenerator: (req) => req.ip,
    redis: redis ?? undefined,
    skipOnError: true,
  });
  await app.register(multipart, {
    limits: { fileSize: 5 * 1024 * 1024 * 1024, files: 10, fieldSize: 1024 * 1024 },
    throwFileSizeLimit: true,
  });

  app.setErrorHandler((err, req, reply) => {
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 429) {
      return reply.code(429).send({ ok: false, error: { code: 'rate_limited', message: 'Too many requests. Slow down and try again shortly.' } });
    }
    const { status: code, body } = errorPayload(err);
    if (code >= 500) req.log.error({ err, url: req.url, method: req.method }, 'request failed');
    else req.log.info({ code, url: req.url }, 'request rejected');
    return reply.code(code).send(body);
  });

  await registerAuth(app);
  await registerRoutes(app);

  const webDist = resolve(import.meta.dirname, '../../web/dist');
  if (existsSync(webDist)) {
    await app.register(fastifyStatic, { root: webDist, prefix: '/', wildcard: true, index: ['index.html'] });
  }

  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/') || req.url === '/healthz') {
      return reply.code(404).send({ ok: false, error: { code: 'not_found', message: 'Endpoint not found' } });
    }
    if (existsSync(webDist)) return reply.type('text/html').sendFile('index.html');
    return reply.code(404).type('text/plain').send('BPanel API. The web panel is not built.');
  });

  return app;
}
