import { createHmac } from 'node:crypto';
import { query } from '../db.js';
import { decrypt } from './crypto.js';

interface HookRow {
  id: string;
  name: string;
  event: string;
  url: string;
  secret_enc: string | null;
}

/**
 * Fire-and-forget outbound webhooks. Delivery must never block or fail the
 * audited operation, so every error is stored on the hook row instead.
 */
export async function fireHooks(event: string, payload: Record<string, unknown>): Promise<void> {
  let hooks: HookRow[] = [];
  try {
    const res = await query<HookRow>('SELECT id, name, event, url, secret_enc FROM api_hooks WHERE enabled = true AND event = $1', [event]);
    hooks = res.rows;
  } catch {
    return;
  }
  if (!hooks.length) return;
  const body = JSON.stringify({ event, ...payload, delivered_at: new Date().toISOString() });
  await Promise.all(hooks.map(async (hook) => {
    try {
      const headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': 'BPanel-Hooks/1.0' };
      if (hook.secret_enc) {
        const secret = decrypt(hook.secret_enc);
        headers['x-bpanel-signature'] = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
      }
      const res = await fetch(hook.url, { method: 'POST', headers, body, signal: AbortSignal.timeout(6_000), redirect: 'error' });
      await query('UPDATE api_hooks SET last_status = $2, last_error = NULL, last_fired_at = now() WHERE id = $1', [hook.id, res.status]).catch(() => undefined);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Webhook delivery failed';
      await query('UPDATE api_hooks SET last_status = NULL, last_error = $2, last_fired_at = now() WHERE id = $1', [hook.id, message.slice(0, 500)]).catch(() => undefined);
    }
  }));
}
