import pg from 'pg';
import { env } from './env.js';

const { Pool } = pg;
(globalThis as unknown as { __bpanelPool?: pg.Pool }).__bpanelPool ??= new Pool({
  connectionString: env.DATABASE_URL,
  max: 20,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  application_name: 'bpanel-api',
});

export const pool = (globalThis as unknown as { __bpanelPool: pg.Pool }).__bpanelPool;

export type Queryable = pg.Pool | pg.PoolClient;

export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<pg.QueryResult<T>> {
  return pool.query<T>(sql, params as never[]);
}

export async function many<T extends pg.QueryResultRow = pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await pool.query<T>(sql, params as never[])).rows;
}

export async function one<T extends pg.QueryResultRow = pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T | null> {
  const res = await pool.query<T>(sql, params as never[]);
  return res.rows[0] ?? null;
}

export async function tx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export interface Page {
  page: number;
  perPage: number;
  offset: number;
}

export function readPage(q: Record<string, unknown>, maxPerPage = 100): Page {
  const page = Math.max(1, Number.parseInt(String(q.page ?? '1'), 10) || 1);
  const perPage = Math.min(maxPerPage, Math.max(1, Number.parseInt(String(q.per_page ?? '25'), 10) || 25));
  return { page, perPage, offset: (page - 1) * perPage };
}

export function pageResult<T>(items: T[], total: number, p: Page) {
  return { items, total, page: p.page, per_page: p.perPage, pages: Math.max(1, Math.ceil(total / p.perPage)) };
}

export async function closePool(): Promise<void> {
  await pool.end();
}
