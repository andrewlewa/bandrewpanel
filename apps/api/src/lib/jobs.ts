import { pool, query } from '../db.js';
import { agentCall, getAgentNode } from './agent.js';
import { isApiError } from './errors.js';

export interface JobRow {
  id: string;
  type: string;
  status: string;
  node_id: string | null;
  account_id: string | null;
  actor_id: string | null;
  payload: { op?: string; params?: Record<string, unknown>; description?: string; [key: string]: unknown };
  result: unknown;
  progress: number;
  attempts: number;
  error: string | null;
}

const running = new Set<string>();
let timer: NodeJS.Timeout | null = null;
let concurrency = 4;

export async function enqueueJob(input: {
  type: string;
  op: string;
  params?: Record<string, unknown>;
  nodeId: string;
  accountId?: string | null;
  actorId?: string | null;
  description?: string;
  idempotencyKey?: string;
}): Promise<JobRow> {
  const payload = JSON.stringify({ op: input.op, params: input.params ?? {}, description: input.description ?? null });
  const res = await query<JobRow>(
    `INSERT INTO jobs (type, node_id, account_id, actor_id, payload, idempotency_key)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6)
     RETURNING *`,
    [input.type, input.nodeId, input.accountId ?? null, input.actorId ?? null, payload, input.idempotencyKey ?? null],
  );
  const job = res.rows[0]!;
  setImmediate(() => void tick());
  return job;
}

export function startJobRunner(limit = 4): void {
  concurrency = limit;
  if (timer) return;
  void query("UPDATE jobs SET status = 'failed', error = 'Interrupted by control-plane restart', finished_at = now() WHERE status = 'running'").catch(() => undefined);
  timer = setInterval(() => void tick(), 1000);
  timer.unref();
  void tick();
}

export function stopJobRunner(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

async function tick(): Promise<void> {
  if (running.size >= concurrency) return;
  for (let i = running.size; i < concurrency; i++) {
    const job = await claim();
    if (!job) return;
    running.add(job.id);
    void execute(job).finally(() => {
      running.delete(job.id);
      setImmediate(() => void tick());
    });
  }
}

async function claim(): Promise<JobRow | null> {
  const res = await pool.query<JobRow>(
    `UPDATE jobs SET status = 'running', started_at = now(), attempts = attempts + 1, progress = 5
     WHERE id = (SELECT id FROM jobs WHERE status = 'queued' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING *`,
  );
  return res.rows[0] ?? null;
}

async function execute(job: JobRow): Promise<void> {
  const op = job.payload?.op;
  if (!job.node_id || !op) {
    await finish(job.id, 'failed', null, 'Job is missing a node or operation');
    return;
  }
  try {
    const node = await getAgentNode(job.node_id);
    const data = await agentCall(node, op, job.payload.params ?? {}, { timeoutMs: 120_000 });
    await finish(job.id, 'succeeded', data, null);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Job failed';
    const retryable = isApiError(err) && err.status === 502 && job.attempts < 2;
    if (retryable) {
      await query("UPDATE jobs SET status = 'queued', error = $2, progress = 0, started_at = NULL WHERE id = $1", [job.id, message]);
      return;
    }
    await finish(job.id, 'failed', null, message);
  }
}

async function finish(jobId: string, status: 'succeeded' | 'failed', result: unknown, error: string | null): Promise<void> {
  await query('UPDATE jobs SET status = $2, result = $3::jsonb, error = $4, progress = $5, finished_at = now() WHERE id = $1', [
    jobId,
    status,
    result === null ? null : JSON.stringify(result),
    error,
    status === 'succeeded' ? 100 : 0,
  ]);
}
