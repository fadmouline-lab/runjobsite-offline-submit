import { FunctionsHttpError } from '@supabase/supabase-js';

/** Matches `withTimeout` message in `lib/supabaseFunctions.ts`. */
export const SUBMISSION_TIMEOUT_MESSAGE = 'Request timed out';

export function hasDefinitiveApplicationError(data: unknown): boolean {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const d = data as Record<string, unknown>;
  if (typeof d.error === 'string' && d.error.trim().length > 0) return true;
  if (d.success === false) return true;
  return false;
}

/**
 * True when the client should fall back to the offline queue (network loss, timeout, 5xx, etc.).
 * False for application/validation failures (4xx with client error semantics, JSON `error`, `success: false`).
 */
export function isTransientSubmissionFailure(error: unknown, data: unknown): boolean {
  if (hasDefinitiveApplicationError(data)) return false;

  if (!error) return false;

  if (error instanceof FunctionsHttpError) {
    const ctx = error.context;
    if (ctx instanceof Response) {
      const status = ctx.status;
      if (status >= 500 || status === 408 || status === 429) return true;
      if (status >= 400 && status < 500) return false;
    }
    return true;
  }

  if (error instanceof Error) {
    if (error.message === SUBMISSION_TIMEOUT_MESSAGE) return true;
    const m = error.message.toLowerCase();
    if (
      m.includes('network request failed') ||
      m.includes('network error') ||
      m.includes('failed to fetch') ||
      m.includes('the internet connection appears to be offline') ||
      m.includes('aborted')
    ) {
      return true;
    }
  }

  const msg = String((error as { message?: unknown })?.message ?? '').toLowerCase();
  if (msg.includes('network') || msg.includes('timeout')) return true;

  return false;
}

export type SubmitInvokeSuccessMode = 'strict' | 'lenient';

/**
 * strict: `success === true` (most submit-* edge functions).
 * lenient: no `error` field and `success !== false` — allows bodies without a `success` key (e.g. submit-pre-task).
 */
export function isInvokeSuccessForOfflineFallback(
  data: unknown,
  error: unknown,
  mode: SubmitInvokeSuccessMode
): boolean {
  if (error) return false;
  if (!data || typeof data !== 'object') return false;
  if (hasDefinitiveApplicationError(data)) return false;
  const d = data as Record<string, unknown>;
  if (mode === 'strict') {
    return d.success === true;
  }
  if ('success' in d) return d.success === true;
  return true;
}

export function formatDefinitiveSubmitMessage(error: unknown, data: unknown): string {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const err = (data as Record<string, unknown>).error;
    if (typeof err === 'string' && err.trim().length > 0) return err.trim();
  }
  if (error instanceof Error && error.message) return error.message;
  return String((error as { message?: unknown })?.message ?? 'Request failed');
}

/**
 * Best-effort user-facing string for a failed edge invoke: prefers JSON `error` on `data`,
 * then JSON body from `FunctionsHttpError` response (clone), then `formatDefinitiveSubmitMessage`, then `fallback`.
 */
export async function resolveDefinitiveEdgeFunctionUserMessage(
  error: unknown,
  data: unknown,
  fallback: string
): Promise<string> {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const err = (data as Record<string, unknown>).error;
    if (typeof err === 'string' && err.trim().length > 0) return err.trim();
  }

  if (error instanceof FunctionsHttpError) {
    const ctx = error.context;
    if (ctx instanceof Response && typeof ctx.clone === 'function') {
      try {
        const contentType = ctx.headers.get('Content-Type')?.split(';')[0]?.trim() ?? '';
        if (contentType.includes('application/json')) {
          const body = (await ctx.clone().json()) as { error?: string };
          if (typeof body?.error === 'string' && body.error.trim().length > 0) {
            return body.error.trim();
          }
        }
      } catch {
        // ignore
      }
    }
  }

  return formatDefinitiveSubmitMessage(error, data).trim() || fallback;
}
