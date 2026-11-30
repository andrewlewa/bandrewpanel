import { buildApp } from './app.js';
import { env } from './env.js';
import { closePool } from './db.js';
import { runMigrations } from './lib/migrate.js';
import { bootstrapAdmin, ensureDefaultSettings } from './lib/bootstrap.js';
import { startJobRunner, stopJobRunner } from './lib/jobs.js';
import { startNodePoller, stopNodePoller } from './lib/poller.js';
import { startBackupScheduler, stopBackupScheduler } from './lib/scheduler.js';
import { closeRedis } from './lib/redis.js';

const app = await buildApp();

await runMigrations((m) => app.log.info(m));
await ensureDefaultSettings();
await bootstrapAdmin((m) => app.log.warn(m));

await app.listen({ port: env.PORT, host: env.HOST });
startJobRunner(4);
startNodePoller(app.log);
startBackupScheduler(app.log);

async function shutdown(signal: string): Promise<void> {
  app.log.info({ signal }, 'shutting down');
  stopJobRunner();
  stopNodePoller();
  stopBackupScheduler();
  await closeRedis();
  await app.close();
  await closePool();
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (err) => app.log.error({ err }, 'unhandled rejection'));
