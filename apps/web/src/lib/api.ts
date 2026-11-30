import type { ApiEnvelope } from '@bpanel/shared';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function getCookie(name: string): string | null {
  const match = document.cookie.match(new RegExp(`(?:^|; )${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}=([^;]*)`));
  return match ? decodeURIComponent(match[1]!) : null;
}

type QueryValue = string | number | boolean | null | undefined;

export interface ApiOptions extends Omit<RequestInit, 'body'> {
  json?: unknown;
  body?: BodyInit;
  query?: Record<string, QueryValue>;
  silent401?: boolean;
}

export const API_BASE = '/api/v1';

export function buildUrl(path: string, query?: Record<string, QueryValue>): string {
  const url = `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`;
  if (!query) return url;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  const qs = params.toString();
  return qs ? `${url}?${qs}` : url;
}

export async function api<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const { json, body, query, silent401, headers: inputHeaders, ...rest } = options;
  const method = (rest.method ?? (json !== undefined ? 'POST' : 'GET')).toUpperCase();
  const headers = new Headers(inputHeaders as HeadersInit);
  headers.set('Accept', 'application/json');
  if (json !== undefined) headers.set('Content-Type', 'application/json');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const csrf = getCookie('bp_csrf');
    if (csrf) headers.set('X-CSRF-Token', csrf);
  }

  let response: Response;
  try {
    response = await fetch(buildUrl(path, query), {
      ...rest,
      method,
      credentials: 'include',
      headers,
      body: json !== undefined ? JSON.stringify(json) : body,
    });
  } catch {
    throw new ApiClientError(0, 'network_error', 'Cannot reach the panel API. Check your connection and try again.');
  }

  const text = await response.text();
  let payload: unknown = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const error = (payload as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    if (response.status === 401 && !silent401 && !path.startsWith('/auth/login')) {
      window.dispatchEvent(new CustomEvent('bpa:unauthorized'));
    }
    throw new ApiClientError(response.status, error?.code ?? 'request_failed', error?.message ?? `Request failed with status ${response.status}`, error?.details);
  }

  const envelope = payload as ApiEnvelope<T> | null;
  if (!envelope || envelope.ok !== true) {
    throw new ApiClientError(response.status, 'invalid_response', 'The server returned an unexpected response');
  }
  return envelope.data;
}

export function apiErrorMessage(error: unknown): string {
  if (error instanceof ApiClientError) return error.message;
  if (error instanceof Error) return error.message;
  return 'Something went wrong. Please try again.';
}

export function apiErrorDetails(error: unknown): string[] {
  if (!(error instanceof ApiClientError)) return [];
  const details = error.details;
  if (Array.isArray(details)) {
    return details.map((d) => (typeof d === 'string' ? d : typeof d === 'object' && d && 'message' in d ? String((d as { message: unknown }).message) : JSON.stringify(d)));
  }
  if (details && typeof details === 'object' && 'issues' in details) {
    const issues = (details as { issues: Array<{ message: string }> }).issues;
    return issues.map((i) => i.message);
  }
  if (typeof details === 'string') return [details];
  return [];
}

export async function downloadFile(path: string, filename?: string): Promise<void> {
  const response = await fetch(buildUrl(path), { credentials: 'include' });
  if (!response.ok) throw new ApiClientError(response.status, 'download_failed', 'The file could not be downloaded');
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename ?? 'download';
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
