import { createHash } from 'node:crypto';
import type pg from 'pg';
import { pool, tx } from '../db.js';
import { fireHooks } from './hooks.js';

export type ActorType = 'user' | 'api_token' | 'system' | 'agent';

export interface AuditInput {
  actorId?: string | null;
  actorType?: ActorType;
  actorIp?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  accountId?: string | null;
  nodeId?: string | null;
  metadata?: Record<string, unknown>;
}

const SENSITIVE = /pass(word)?|secret|token|key|authorization|cookie|private/i;

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[deep]';
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE.test(k) ? '[redacted]' : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

/** Append-only, hash-chained audit trail. Serialized with an advisory lock. */
export async function writeAudit(input: AuditInput, client?: pg.PoolClient): Promise<void> {
  const metadata = JSON.stringify(redact(input.metadata ?? {}));
  const run = async (c: pg.PoolClient) => {
    await c.query("SELECT pg_advisory_xact_lock(hashtext('bpanel.audit.chain'))");
    const prev = await c.query<{ hash: string }>('SELECT hash FROM audit_logs ORDER BY id DESC LIMIT 1');
    const prevHash = prev.rows[0]?.hash ?? '';
    const payload = JSON.stringify({
      a: input.action,
      t: input.targetType ?? null,
      i: input.targetId ?? null,
      ac: input.accountId ?? null,
      n: input.nodeId ?? null,
      u: input.actorId ?? null,
      m: metadata,
      at: new Date().toISOString(),
    });
    const hash = createHash('sha256').update(prevHash).update(payload).digest('hex');
    await c.query(
      `INSERT INTO audit_logs (actor_id, actor_type, actor_ip, action, target_type, target_id, account_id, node_id, metadata, prev_hash, hash, payload)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12)`,
      [
        input.actorId ?? null,
        input.actorType ?? 'user',
        input.actorIp ?? null,
        input.action,
        input.targetType ?? null,
        input.targetId ?? null,
        input.accountId ?? null,
        input.nodeId ?? null,
        metadata,
        prevHash,
        hash,
        payload,
      ],
    );
  };
  if (client) await run(client);
  else {
    await tx(run);
    void fireHooks(input.action, {
      target_type: input.targetType ?? null,
      target_id: input.targetId ?? null,
      account_id: input.accountId ?? null,
      node_id: input.nodeId ?? null,
      actor_id: input.actorId ?? null,
      metadata: JSON.parse(metadata) as Record<string, unknown>,
    });
  }
}

export async function verifyAuditChain(limit = 1000): Promise<{ ok: boolean; checked: number; brokenAt: string | null }> {
  const res = await pool.query<{ id: string; hash: string; prev_hash: string; payload: string | null }>(
    'SELECT id, hash, prev_hash, payload FROM audit_logs ORDER BY id DESC LIMIT $1',
    [limit],
  );
  const rows = res.rows.reverse();
  let prev = '';
  for (const row of rows) {
    if (row.prev_hash !== prev) return { ok: false, checked: rows.length, brokenAt: row.id };
    // Legacy rows predate the stored payload and can only be linked, not
    // recomputed; every new row must hash exactly to prev_hash + payload.
    if (row.payload !== null) {
      const expected = createHash('sha256').update(row.prev_hash).update(row.payload).digest('hex');
      if (expected !== row.hash) return { ok: false, checked: rows.length, brokenAt: row.id };
    }
    prev = row.hash;
  }
  return { ok: true, checked: rows.length, brokenAt: null };
}
