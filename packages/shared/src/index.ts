import { z } from 'zod';

export type Role = 'admin' | 'reseller' | 'client';
export type AccountStatus = 'active' | 'suspended' | 'terminated' | 'pending';
export type NodeStatus = 'online' | 'offline' | 'degraded' | 'maintenance' | 'pending';
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface UserPublic {
  id: string;
  email: string;
  username: string;
  role: Role;
  status: 'active' | 'suspended' | 'locked';
  full_name: string | null;
  company: string | null;
  locale: string;
  timezone: string;
  theme: string;
  totp_enabled: boolean;
  account_id: string | null;
  last_login_at: string | null;
  created_at: string;
}

export interface Branding {
  panel_name: string;
  accent: string;
  support_url: string | null;
  logo_url: string | null;
  footer_text: string;
  version: string;
}

export interface SessionInfo {
  user: UserPublic;
  csrf_token: string;
  branding: Branding;
  impersonating: boolean;
  permissions: string[];
  must_change_password: boolean;
}

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  per_page: number;
  pages: number;
}

export interface ApiEnvelope<T> { ok: true; data: T }
export interface ApiErrorEnvelope { ok: false; error: { code: string; message: string; details?: unknown } }

export interface NodeInfo {
  id: string;
  name: string;
  hostname: string;
  address: string;
  agent_port: number;
  scheme: string;
  status: NodeStatus;
  roles: string[];
  capabilities: Record<string, boolean | string | number>;
  version: string | null;
  os: string | null;
  is_default: boolean;
  max_accounts: number;
  last_heartbeat_at: string | null;
  metrics: NodeMetrics;
  notes: string | null;
  account_count?: number;
}

export interface NodeMetrics {
  cpu_percent?: number;
  mem_used_bytes?: number;
  mem_total_bytes?: number;
  disk_used_bytes?: number;
  disk_total_bytes?: number;
  load1?: number;
  load5?: number;
  load15?: number;
  uptime_seconds?: number;
  processes?: number;
  net_rx_bytes?: number;
  net_tx_bytes?: number;
  hostname?: string;
  kernel?: string;
  agent_version?: string;
  services?: Record<string, string>;
}

export interface AccountInfo {
  id: string;
  username: string;
  domain: string;
  status: AccountStatus;
  node_id: string;
  node_name?: string;
  package_id: string | null;
  package_name?: string;
  user_id: string | null;
  reseller_id: string | null;
  home_dir: string;
  ip: string | null;
  disk_used_mb: number;
  bandwidth_used_mb: number;
  inodes_used: number;
  disk_limit_mb?: number;
  bandwidth_limit_mb?: number;
  created_at: string;
}

export interface JobInfo {
  id: string;
  type: string;
  status: JobStatus;
  progress: number;
  account_id: string | null;
  node_id: string | null;
  error: string | null;
  result: unknown;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export const NODE_ROLES = ['web', 'mail', 'dns', 'db', 'backup'] as const;
export type NodeRole = (typeof NODE_ROLES)[number];

export const DNS_RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'CAA', 'NS', 'PTR', 'SOA', 'DMARC'] as const;
export type DnsRecordType = (typeof DNS_RECORD_TYPES)[number];

export const PHP_VERSIONS = ['8.5', '8.4', '8.3', '8.2', '8.1'] as const;
export const APP_KINDS = ['node', 'python', 'ruby'] as const;

const DOMAIN_RE = /^(?=.{1,253}$)(?!-)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

export const emailSchema = z.string().trim().toLowerCase().email().max(254);
export const domainSchema = z.string().trim().toLowerCase().min(3).max(253).regex(DOMAIN_RE, 'Enter a valid domain name, for example example.com');
export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(16)
  .regex(/^[a-z][a-z0-9]*$/, 'Start with a letter and use only lowercase letters and numbers')
  .refine((v) => !['root', 'admin', 'administrator', 'postgres', 'mysql', 'vmail', 'www-data', 'nobody', 'system', 'daemon', 'bin', 'sync'].includes(v), 'That username is reserved');
export const dbNameSchema = z.string().trim().toLowerCase().min(3).max(63).regex(/^[a-z][a-z0-9_]*$/, 'Use lowercase letters, numbers and underscores');
export const passwordSchema = z.string().min(12, 'Use at least 12 characters').max(200);

export const paginationQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  per_page: z.coerce.number().int().min(1).max(100).default(25),
  q: z.string().trim().max(200).optional(),
  sort: z.string().max(40).optional(),
  dir: z.enum(['asc', 'desc']).default('desc'),
});

export const dnsRecordInput = z.object({
  name: z.string().trim().min(1).max(253),
  type: z.enum(DNS_RECORD_TYPES),
  content: z.string().trim().min(1).max(4096),
  ttl: z.coerce.number().int().min(60).max(604800).optional(),
  priority: z.coerce.number().int().min(0).max(65535).optional(),
  enabled: z.boolean().default(true),
});

export const cronField = z.string().trim().regex(/^[\d*/,\-]+$/, 'Invalid cron expression').max(64);

export function isValidDomain(value: string): boolean {
  return DOMAIN_RE.test(value);
}

export function formatBytes(bytes: number | null | undefined, decimals = 1): string {
  if (!bytes || bytes < 1) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(decimals))} ${sizes[i]}`;
}

export const ROLE_LABEL: Record<Role, string> = { admin: 'Administrator', reseller: 'Reseller', client: 'Client' };

export interface FeatureRow {
  module: string;
  feature: string;
  status: 'implemented' | 'partial' | 'external' | 'not_supported';
  notes?: string;
}
