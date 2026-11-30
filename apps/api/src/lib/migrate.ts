import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pool, tx } from '../db.js';

function migrationsDir(): string {
  const candidates = [
    process.env.BPANEL_MIGRATIONS_DIR,
    resolve(process.cwd(), 'db/migrations'),
    resolve(process.cwd(), '../../db/migrations'),
    resolve(import.meta.dirname, '../../../../db/migrations'),
  ].filter(Boolean) as string[];
  for (const dir of candidates) if (existsSync(dir)) return dir;
  throw new Error('Could not locate db/migrations directory');
}

export async function runMigrations(log: (msg: string) => void = () => undefined): Promise<number> {
  const dir = migrationsDir();
  await pool.query('CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const applied = new Set((await pool.query<{ version: string }>('SELECT version FROM schema_migrations')).rows.map((r) => r.version));
  let count = 0;
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(resolve(dir, file), 'utf8');
    log(`applying ${file}`);
    await tx(async (client) => {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
    });
    count++;
  }
  return count;
}
