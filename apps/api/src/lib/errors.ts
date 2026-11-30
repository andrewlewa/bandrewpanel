import { ZodError } from 'zod';

export class ApiError extends Error {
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

export const badRequest = (message: string, details?: unknown) => new ApiError(400, 'bad_request', message, details);
export const unauthorized = (message = 'Authentication required') => new ApiError(401, 'unauthorized', message);
export const forbidden = (message = 'You do not have permission to perform this action') => new ApiError(403, 'forbidden', message);
export const notFound = (what = 'Resource') => new ApiError(404, 'not_found', `${what} not found`);
export const conflict = (message: string, details?: unknown) => new ApiError(409, 'conflict', message, details);
export const unprocessable = (message: string, details?: unknown) => new ApiError(422, 'validation_failed', message, details);
export const tooMany = (message = 'Too many requests') => new ApiError(429, 'rate_limited', message);
export const agentError = (message: string, details?: unknown) => new ApiError(502, 'agent_error', message, details);
export const notSupported = (message: string) => new ApiError(501, 'not_supported', message);

export function isApiError(err: unknown): err is ApiError {
  return err instanceof ApiError;
}

export function errorPayload(err: unknown): { status: number; body: { ok: false; error: { code: string; message: string; details?: unknown } } } {
  if (err instanceof ApiError) {
    return { status: err.status, body: { ok: false, error: { code: err.code, message: err.message, ...(err.details !== undefined ? { details: err.details } : {}) } } };
  }
  if (err instanceof ZodError || (typeof err === 'object' && err !== null && (err as { name?: string }).name === 'ZodError' && Array.isArray((err as { issues?: unknown }).issues))) {
    const issues = (err as ZodError).issues ?? [];
    return {
      status: 422,
      body: { ok: false, error: { code: 'validation_failed', message: 'The request contains invalid fields', details: issues.map((i) => ({ path: i.path.join('.'), message: i.message })) } },
    };
  }
  const pg = err as { code?: string; constraint?: string; detail?: string };
  if (pg?.code === '23505' || pg?.code === '23505') {
    return { status: 409, body: { ok: false, error: { code: 'conflict', message: 'That value already exists', details: pg.detail } } };
  }
  if (pg?.code === '23503') {
    return { status: 409, body: { ok: false, error: { code: 'in_use', message: 'This resource is still referenced by another record' } } };
  }
  return { status: 500, body: { ok: false, error: { code: 'internal_error', message: 'An unexpected error occurred' } } };
}
