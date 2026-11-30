import { query } from '../db.js';
import { agentCall, getAgentNode, probeNode } from './agent.js';
import { env } from '../env.js';

interface Metrics {
  cpu_percent: number;
  mem_used_bytes: number;
  mem_total_bytes: number;
  disk_used_bytes: number;
  disk_total_bytes: number;
  net_rx_bytes: number;
  net_tx_bytes: number;
  load1: number;
  load5: number;
  load15: number;
  processes: number;
}

let stopped = false;

export function startNodePoller(log: { info: (o: object, m?: string) => void; error: (o: object, m?: string) => void }): void {
  stopped = false;
  const tick = async () => {
    if (stopped) return;
    try {
      const res = await query<{ id: string; name: string }>('SELECT id, name FROM nodes ORDER BY is_default DESC, name LIMIT 50');
      for (const node of res.rows) {
        const probe = await probeNode(node.id);
        if (!probe.ok) continue;
        try {
          const agent = await getAgentNode(node.id);
          const m = await agentCall<Metrics>(agent, 'system.metrics', {}, { timeoutMs: 8000, markOffline: false });
          await query(
            `INSERT INTO resource_samples (node_id, cpu_percent, mem_used_bytes, mem_total_bytes, disk_used_bytes, disk_total_bytes, net_rx_bytes, net_tx_bytes, load1, load5, load15, processes)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
            [node.id, m.cpu_percent, m.mem_used_bytes, m.mem_total_bytes, m.disk_used_bytes, m.disk_total_bytes, m.net_rx_bytes, m.net_tx_bytes, m.load1, m.load5, m.load15, m.processes],
          );
          await query('UPDATE nodes SET metrics = $2::jsonb, last_heartbeat_at = now(), status = $3 WHERE id = $1', [
            node.id,
            JSON.stringify(m),
            probe.health?.capabilities ? 'online' : 'degraded',
          ]);
        } catch (err) {
          log.error({ err, node: node.name }, 'metrics collection failed');
        }
      }
      // Trim old samples (keep 30 days at 30s resolution is too much; keep 7 days)
      if (Math.random() < 0.05) {
        await query("DELETE FROM resource_samples WHERE captured_at < now() - interval '7 days'").catch(() => undefined);
      }
    } catch (err) {
      log.error({ err }, 'node poller error');
    } finally {
      if (!stopped) setTimeout(() => void tick(), env.NODE_POLL_INTERVAL_MS).unref();
    }
  };
  void tick();
}

export function stopNodePoller(): void {
  stopped = true;
}
