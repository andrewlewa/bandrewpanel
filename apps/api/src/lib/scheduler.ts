import type { FastifyBaseLogger } from 'fastify';
import { query } from '../db.js';
import { agentCall, getAgentNode } from './agent.js';

interface ScheduleRow {
  id: string;
  account_id: string;
  frequency: 'daily' | 'weekly' | string;
  hour: number;
  retention_days: number;
  last_run_at: string | null;
  username: string;
  node_id: string;
}

let timer: NodeJS.Timeout | null = null;
let renewTimer: NodeJS.Timeout | null = null;
let running = false;

export function startBackupScheduler(log: FastifyBaseLogger): void {
  if (timer) return;
  timer = setInterval(() => void tick(log), 60_000);
  timer.unref();
  renewTimer = setInterval(() => void renewCertificates(log), 6 * 60 * 60 * 1000);
  renewTimer.unref();
  void tick(log);
  void renewCertificates(log);
}

export function stopBackupScheduler(): void {
  if (timer) clearInterval(timer);
  if (renewTimer) clearInterval(renewTimer);
  timer = null;
  renewTimer = null;
}

async function tick(log: FastifyBaseLogger): Promise<void> {
  if (running) return;
  running = true;
  try {
    const res = await query<ScheduleRow>(
      `SELECT s.id, s.account_id, s.frequency, s.hour, s.retention_days, s.last_run_at, a.username, a.node_id
       FROM backup_schedules s JOIN accounts a ON a.id = s.account_id
       WHERE s.enabled = true AND a.status = 'active'
         AND extract(hour from now()) >= s.hour
         AND (s.last_run_at IS NULL OR s.last_run_at < CASE WHEN s.frequency = 'weekly' THEN now() - interval '7 days' ELSE now() - interval '1 day' END)
       ORDER BY s.last_run_at NULLS FIRST
       LIMIT 5`,
    );
    for (const schedule of res.rows) {
      await runSchedule(schedule, log);
    }
  } catch (err) {
    log.warn({ err }, 'backup scheduler tick failed');
  } finally {
    running = false;
  }
}

async function runSchedule(schedule: ScheduleRow, log: FastifyBaseLogger): Promise<void> {
  const row = await query<{ id: string }>(
    `INSERT INTO backups (account_id, node_id, kind, destination, status, started_at)
     VALUES ($1,$2,'full','local','running',now()) RETURNING id`,
    [schedule.account_id, schedule.node_id],
  );
  const backupId = row.rows[0]!.id;
  try {
    const node = await getAgentNode(schedule.node_id);
    const result = await agentCall<{ path: string; size_bytes: number; sha256: string }>(
      node,
      'backup.create',
      { username: schedule.username, kind: 'full' },
      { timeoutMs: 900_000 },
    );
    const retention = Math.max(1, Math.min(365, Number(schedule.retention_days) || 7));
    await query(
      `UPDATE backups SET status = 'completed', path = $2, size_mb = $3, checksum = $4, finished_at = now(),
         expires_at = now() + ($5 || ' days')::interval WHERE id = $1`,
      [backupId, result.path, Math.round(result.size_bytes / 1024 / 1024), result.sha256, String(retention)],
    );
    await query('UPDATE backup_schedules SET last_run_at = now() WHERE id = $1', [schedule.id]);
    log.info({ account: schedule.username, backup: backupId, size: result.size_bytes }, 'scheduled backup completed');
    await prune(schedule, node, log);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Scheduled backup failed';
    await query("UPDATE backups SET status = 'failed', error = $2, finished_at = now() WHERE id = $1", [backupId, message]).catch(() => undefined);
    log.warn({ err, account: schedule.username }, 'scheduled backup failed');
  }
}

async function prune(schedule: ScheduleRow, node: Awaited<ReturnType<typeof getAgentNode>>, log: FastifyBaseLogger): Promise<void> {
  const old = await query<{ id: string; path: string | null }>(
    "SELECT id, path FROM backups WHERE account_id = $1 AND path IS NOT NULL AND created_at < now() - ($2 || ' days')::interval",
    [schedule.account_id, String(Math.max(1, Math.min(365, Number(schedule.retention_days) || 7)))],
  );
  for (const backup of old.rows) {
    if (backup.path) await agentCall(node, 'backup.delete', { username: schedule.username, path: backup.path }, { timeoutMs: 60_000 }).catch(() => undefined);
    await query('DELETE FROM backups WHERE id = $1', [backup.id]);
  }
  if (old.rowCount) log.info({ account: schedule.username, pruned: old.rowCount }, 'expired backups pruned');
}

interface CertRow {
  id: string;
  account_id: string;
  node_id: string;
  domain: string;
  kind: string;
  docroot: string | null;
}

async function renewCertificates(log: FastifyBaseLogger): Promise<void> {
  try {
    const due = await query<CertRow>(
      `SELECT s.id, s.account_id, a.node_id, s.domain, s.kind, d.docroot
       FROM ssl_certificates s JOIN accounts a ON a.id = s.account_id
       LEFT JOIN domains d ON d.account_id = s.account_id AND d.name = s.domain
       WHERE s.status = 'active' AND s.auto_renew = true AND s.expires_at < now() + interval '30 days'
       ORDER BY s.expires_at LIMIT 5`,
    );
    for (const cert of due.rows) {
      try {
        const node = await getAgentNode(cert.node_id);
        if (cert.kind === 'letsencrypt') {
          const emailRow = await query<{ value: string }>("SELECT value FROM settings WHERE key = 'ssl.acme_email'");
          const email = emailRow.rows[0]?.value;
          if (!email) continue;
          await agentCall(node, 'ssl.issue', { domain: cert.domain, docroot: cert.docroot, email }, { timeoutMs: 300_000 });
        } else if (cert.kind === 'selfsigned') {
          await agentCall(node, 'ssl.selfsigned', { domain: cert.domain }, { timeoutMs: 60_000 });
        } else {
          continue;
        }
        const days = cert.kind === 'letsencrypt' ? 90 : 365;
        await query("UPDATE ssl_certificates SET issued_at = now(), expires_at = now() + ($2 || ' days')::interval, last_error = NULL WHERE id = $1", [cert.id, String(days)]);
        log.info({ domain: cert.domain, kind: cert.kind }, 'certificate renewed');
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Certificate renewal failed';
        await query("UPDATE ssl_certificates SET last_error = $2 WHERE id = $1", [cert.id, message]).catch(() => undefined);
        log.warn({ err, domain: cert.domain }, 'certificate renewal failed');
      }
    }
  } catch (err) {
    log.warn({ err }, 'certificate renewal sweep failed');
  }
}
