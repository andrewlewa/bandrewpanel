import { query } from '../db.js';
import { env } from '../env.js';
import type { Branding } from '@bpanel/shared';

const DEFAULTS: Record<string, unknown> = {
  'branding.panel_name': env.PANEL_NAME,
  'branding.accent': '#F97316',
  'branding.support_url': null,
  'branding.logo_url': null,
  'branding.show_wordmark': true,
  'branding.footer_text': 'BPanel — hosting control panel',
  'security.password_min_length': 12,
  'security.session_hours': 12,
  'security.idle_minutes': 120,
  'security.max_login_attempts': 5,
  'security.lockout_minutes': 15,
  'updates.channel': 'stable',
  'updates.auto': false,
  'mail.default_quota_mb': 1024,
  'backup.retention_days': 14,
  'server.profile': 'full',
  'dns.public_ip': '',
};

export async function getSetting<T = unknown>(key: string): Promise<T> {
  const res = await query<{ value: T }>('SELECT value FROM settings WHERE key = $1', [key]);
  return (res.rows[0]?.value ?? DEFAULTS[key]) as T;
}

export async function setSetting(key: string, value: unknown, actorId?: string | null): Promise<void> {
  await query(
    `INSERT INTO settings (key, value, updated_by) VALUES ($1,$2::jsonb,$3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [key, JSON.stringify(value), actorId ?? null],
  );
}

export async function allSettings(): Promise<Record<string, unknown>> {
  const res = await query<{ key: string; value: unknown }>('SELECT key, value FROM settings');
  const out = { ...DEFAULTS };
  for (const row of res.rows) out[row.key] = row.value;
  return out;
}

let cachedBranding: { at: number; value: Branding } | null = null;

export async function getBranding(): Promise<Branding> {
  if (cachedBranding && Date.now() - cachedBranding.at < 30_000) return cachedBranding.value;
  const s = await allSettings();
  const value: Branding = {
    panel_name: String(s['branding.panel_name'] ?? 'BPanel'),
    accent: String(s['branding.accent'] ?? '#F97316'),
    support_url: (s['branding.support_url'] as string | null) ?? null,
    logo_url: (s['branding.logo_url'] as string | null) ?? null,
    show_wordmark: s['branding.show_wordmark'] !== false && s['branding.show_wordmark'] !== 'false',
    footer_text: String(s['branding.footer_text'] ?? ''),
    version: '1.0.0',
  };
  cachedBranding = { at: Date.now(), value };
  return value;
}

export function invalidateBranding(): void {
  cachedBranding = null;
}
