import { pool } from '../db.js';

const tails = new Map<string, Promise<unknown>>();

/**
 * Serializes mutating operations for a single hosting account across every
 * control-plane instance. The in-process queue avoids piling up database
 * connections for the same account; the PostgreSQL advisory lock is the
 * cross-process guarantee. The lock dies with the database connection, so a
 * crashed API cannot leave an account permanently locked.
 */
export async function withAccountLock<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
  const previous = tails.get(accountId) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const tail = previous.catch(() => undefined).then(() => gate);
  tails.set(accountId, tail);
  await previous.catch(() => undefined);

  let client: import('pg').PoolClient;
  try {
    client = await pool.connect();
  } catch (err) {
    release();
    if (tails.get(accountId) === tail) tails.delete(accountId);
    throw err;
  }

  const key = `bpanel.account:${accountId}`;
  try {
    await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [key]);
    return await fn();
  } finally {
    await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [key]).catch(() => undefined);
    client.release();
    release();
    if (tails.get(accountId) === tail) tails.delete(accountId);
  }
}
