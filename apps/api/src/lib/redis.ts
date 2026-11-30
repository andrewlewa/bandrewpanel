import { Redis } from 'ioredis';
import { env } from '../env.js';

let client: Redis | null = null;

export async function connectRedis(): Promise<Redis | null> {
  if (!env.REDIS_URL) return null;
  if (client) return client;
  client = new Redis(env.REDIS_URL, {
    lazyConnect: true,
    connectTimeout: 2_000,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    retryStrategy: (times) => (times > 3 ? null : Math.min(times * 200, 1_000)),
  });
  client.on('error', () => undefined);
  await client.connect().catch(() => undefined);
  return client;
}

export function getRedis(): Redis | null {
  return client;
}

export async function closeRedis(): Promise<void> {
  if (!client) return;
  await client.quit().catch(() => undefined);
  client = null;
}
