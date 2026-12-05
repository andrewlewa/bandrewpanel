import { config } from 'dotenv';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

const candidates = [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env'), '/etc/bpanel/api.env'];
for (const path of candidates) if (existsSync(path)) config({ path, override: false });

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATA_DIR: z.string().default(process.env.NODE_ENV === 'production' ? '/var/lib/bpanel' : resolve(process.cwd(), '.data')),
  PORT: z.coerce.number().int().min(1).max(65535).default(7000),
  HOST: z.string().default('127.0.0.1'),
  PUBLIC_URL: z.string().url().default('http://localhost:7000'),
  PANEL_NAME: z.string().default('BPanel'),
  DATABASE_URL: z.string().min(1),
  ENCRYPTION_KEY: z.string().optional(),
  SESSION_SECRET: z.string().min(16, 'SESSION_SECRET must be at least 16 chars'),
  BOOTSTRAP_ADMIN_EMAIL: z.string().email().default('admin@bpanel.local'),
  BOOTSTRAP_ADMIN_USERNAME: z.string().default('admin'),
  BOOTSTRAP_ADMIN_PASSWORD: z.string().min(12),
  AGENT_TIMEOUT_MS: z.coerce.number().int().default(30000),
  NODE_POLL_INTERVAL_MS: z.coerce.number().int().default(30000),
  SMTP_URL: z.string().optional(),
  SMTP_FROM: z.string().default('BPanel <no-reply@bpanel.local>'),
  REDIS_URL: z.string().url().optional(),
  COOKIE_SECURE: z.enum(['true', 'false']).optional(),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:\n' + parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'));
  process.exit(1);
}

export const env = parsed.data;
export const isProd = env.NODE_ENV === 'production';
export const isTest = env.NODE_ENV === 'test';
export const secureCookies = env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : isProd;

if (isProd && !env.ENCRYPTION_KEY) {
  console.error('ENCRYPTION_KEY is required in production');
  process.exit(1);
}
