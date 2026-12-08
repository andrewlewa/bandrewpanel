import { createHmac, randomBytes, createHash } from 'node:crypto';
import { env } from '../env.js';
import { query } from '../db.js';
import { decrypt } from './crypto.js';
import { agentError, notFound } from './errors.js';

export interface AgentNode {
  id: string;
  name: string;
  address: string;
  agent_port: number;
  scheme: string;
  secret_enc: string | null;
  status: string;
}

export interface AgentResponse<T> {
  ok: boolean;
  data?: T;
  error?: { code?: string; message?: string; details?: unknown };
}

export function nodeBaseUrl(node: Pick<AgentNode, 'address' | 'agent_port' | 'scheme'>): string {
  const host = node.address.includes(':') && !node.address.startsWith('[') ? `[${node.address}]` : node.address;
  return `${node.scheme}://${host}:${node.agent_port}`;
}

export async function getAgentNode(nodeId: string): Promise<AgentNode> {
  const res = await query<AgentNode>(
    'SELECT id, name, address, agent_port, scheme, secret_enc, status FROM nodes WHERE id = $1',
    [nodeId],
  );
  const node = res.rows[0];
  if (!node) throw notFound('Node');
  if (!node.secret_enc) throw agentError(`Node ${node.name} has no agent secret configured`);
  return node;
}

export interface AgentCallOptions {
  timeoutMs?: number;
  markOffline?: boolean;
}

let lastFailureMark = new Map<string, number>();

export async function agentCall<T = unknown>(
  node: AgentNode,
  op: string,
  params: Record<string, unknown> = {},
  opts: AgentCallOptions = {},
): Promise<T> {
  const body = JSON.stringify({ op, params });
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = randomBytes(16).toString('hex');
  const secret = decrypt(node.secret_enc!);
  const bodyHash = createHash('sha256').update(body).digest('hex');
  const signature = createHmac('sha256', secret).update(`${node.id}\n${timestamp}\n${nonce}\n${bodyHash}`).digest('hex');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), opts.timeoutMs ?? env.AGENT_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${nodeBaseUrl(node)}/v1/op`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-bpanel-node': node.id,
        'x-bpanel-timestamp': timestamp,
        'x-bpanel-nonce': nonce,
        'x-bpanel-signature': signature,
        'user-agent': 'bpanel-control-plane/1.0',
      },
      body,
      signal: controller.signal,
    });
  } catch (err) {
    const message = err instanceof Error && err.name === 'AbortError' ? 'Node agent timed out' : 'Node agent is unreachable';
    if (opts.markOffline !== false) await markFailure(node.id, message);
    throw agentError(message, { op, node: node.name });
  } finally {
    clearTimeout(timeout);
  }

  const text = await res.text();
  let parsed: AgentResponse<T> | null = null;
  try {
    parsed = text ? (JSON.parse(text) as AgentResponse<T>) : null;
  } catch {
    throw agentError(`Node agent returned an invalid response (HTTP ${res.status})`, { op, body: text.slice(0, 300) });
  }
  if (!res.ok || !parsed?.ok) {
    const message = parsed?.error?.message ?? `Node agent request failed (HTTP ${res.status})`;
    if (res.status >= 500) await markFailure(node.id, message);
    throw agentError(message, { op, node: node.name, code: parsed?.error?.code });
  }
  if (opts.markOffline !== false) await markSuccess(node.id);
  return parsed.data as T;
}

async function markFailure(nodeId: string, reason: string): Promise<void> {
  const now = Date.now();
  if ((lastFailureMark.get(nodeId) ?? 0) > now - 15_000) return;
  lastFailureMark.set(nodeId, now);
  await query(
    `UPDATE nodes SET status = CASE WHEN status = 'online' THEN 'degraded'::node_status ELSE 'offline'::node_status END,
     metrics = metrics || $2::jsonb, updated_at = now() WHERE id = $1`,
    [nodeId, JSON.stringify({ last_error: reason, last_error_at: new Date().toISOString() })],
  ).catch(() => undefined);
}

async function markSuccess(nodeId: string): Promise<void> {
  if ((lastFailureMark.get(nodeId) ?? 0) > Date.now() - 20_000) {
    lastFailureMark.delete(nodeId);
    await query("UPDATE nodes SET status = 'online', last_heartbeat_at = now() WHERE id = $1 AND status <> 'maintenance'", [nodeId]).catch(() => undefined);
  }
}

export interface HealthData {
  version: string;
  hostname: string;
  os: string;
  kernel: string;
  uptime_seconds: number;
  capabilities: Record<string, boolean>;
  services?: Record<string, string>;
}

export async function agentHealth(node: AgentNode): Promise<HealthData> {
  return agentCall<HealthData>(node, 'system.health', {}, { timeoutMs: 8000 });
}

export async function probeNode(nodeId: string): Promise<{ ok: boolean; health?: HealthData; error?: string }> {
  try {
    const node = await getAgentNode(nodeId);
    const health = await agentHealth(node);
    await query(
      `UPDATE nodes SET status = 'online', version = $2, os = $3, capabilities = $4::jsonb,
       last_heartbeat_at = now(), updated_at = now() WHERE id = $1`,
      [nodeId, health.version, health.os, JSON.stringify(health.capabilities)],
    );
    if (health.services) {
      for (const [name, status] of Object.entries(health.services)) {
        await query(
          `INSERT INTO services (node_id, name, display_name, status, last_checked_at)
           VALUES ($1,$2,$3,$4,now())
           ON CONFLICT (node_id, name) DO UPDATE SET status = EXCLUDED.status, last_checked_at = now()`,
          [nodeId, name, name, status],
        );
      }
    }
    return { ok: true, health };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'probe failed' };
  }
}

function signedHeaders(node: AgentNode, body: string | Uint8Array, extra = ''): Record<string, string> {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = randomBytes(16).toString('hex');
  const secret = decrypt(node.secret_enc!);
  const hash = createHash('sha256').update(body).digest('hex');
  const message = `${node.id}\n${timestamp}\n${nonce}\n${hash}${extra ? `\n${extra}` : ''}`;
  const signature = createHmac('sha256', secret).update(message).digest('hex');
  return {
    'x-bpanel-node': node.id,
    'x-bpanel-timestamp': timestamp,
    'x-bpanel-nonce': nonce,
    'x-bpanel-signature': signature,
    'user-agent': 'bpanel-control-plane/1.0',
  };
}

export async function agentUpload(node: AgentNode, username: string, remotePath: string, data: Buffer, overwrite = false): Promise<unknown> {
  const encodedPath = encodeURIComponent(remotePath);
  const overwriteFlag = overwrite ? '1' : '0';
  const headers = signedHeaders(node, data, `${username}\n${encodedPath}\n${overwriteFlag}`);
  const res = await fetch(`${nodeBaseUrl(node)}/v1/upload`, {
    method: 'POST',
    headers: {
      ...headers,
      'content-type': 'application/octet-stream',
      'x-bpanel-username': username,
      'x-bpanel-path': encodedPath,
      'x-bpanel-overwrite': overwriteFlag,
    },
    body: new Uint8Array(data),
  });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  if (!res.ok || !parsed?.ok) throw agentError(parsed?.error?.message ?? `Upload failed (HTTP ${res.status})`);
  return parsed.data;
}

export async function agentDownload(node: AgentNode, username: string, remotePath: string): Promise<{ data: Buffer; contentType: string; filename: string }> {
  const body = JSON.stringify({ username, path: remotePath });
  const headers = signedHeaders(node, body);
  const res = await fetch(`${nodeBaseUrl(node)}/v1/download`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body,
  });
  if (!res.ok) {
    const text = await res.text();
    let message = `Download failed (HTTP ${res.status})`;
    try {
      message = JSON.parse(text)?.error?.message ?? message;
    } catch {
      /* ignore */
    }
    throw agentError(message);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  return {
    data: buffer,
    contentType: res.headers.get('content-type') ?? 'application/octet-stream',
    filename: remotePath.split('/').pop() ?? 'download',
  };
}
