const tails = new Map<string, Promise<unknown>>();

/**
 * Serializes mutating operations for a single hosting account inside this
 * control-plane process. Provisioning and termination both touch the same
 * system user, site and PHP-FPM pool, so they must never overlap.
 *
 * For a multi-instance control plane this should be backed by a Postgres
 * advisory lock or Redis lease; the single API process uses this in-memory
 * queue.
 */
export async function withAccountLock<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
  const previous = tails.get(accountId) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const tail = previous.catch(() => undefined).then(() => gate);
  tails.set(accountId, tail);
  await previous.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
    if (tails.get(accountId) === tail) tails.delete(accountId);
  }
}
