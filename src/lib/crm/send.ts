/**
 * One way to send a change to the CRM API and read its refusal (Inflect
 * Business P03.2b, shared since P04.2c): the CRM screens and CRM's section of
 * the admin console both use it, and a route directory is not a module
 * another surface imports from.
 *
 * Client-safe: `fetch` and the shared API error reader, nothing else.
 */
import { apiErrorMessage } from '@/lib/api-error';

export type CrmSendResult<T> =
    | { ok: true; body: T }
    | {
          ok: false;
          message: string;
          status: number;
          /** The refusal's reason code, when the server gave one. */
          reason: string | null;
          /** The refusal's details (`error.details`), e.g. the record as it is now with a stale version. */
          details: Readonly<Record<string, unknown>> | null;
      };

/** The reason code a refusal from the CRM API carries (`error.details.reason`), if any. */
export function refusalReasonOf(body: unknown): string | null {
    if (!body || typeof body !== 'object') return null;
    const error = (body as { error?: unknown }).error;
    if (!error || typeof error !== 'object') return null;
    const details = (error as { details?: unknown }).details;
    if (!details || typeof details !== 'object' || Array.isArray(details)) return null;
    const reason = (details as { reason?: unknown }).reason;
    return typeof reason === 'string' && /^[A-Z][A-Z_]{1,63}$/.test(reason) ? reason : null;
}

/** The details a refusal from the CRM API carries (`error.details`), when they are an object. */
export function refusalDetailsOf(body: unknown): Readonly<Record<string, unknown>> | null {
    if (!body || typeof body !== 'object') return null;
    const error = (body as { error?: unknown }).error;
    if (!error || typeof error !== 'object') return null;
    const details = (error as { details?: unknown }).details;
    return details && typeof details === 'object' && !Array.isArray(details) ? (details as Record<string, unknown>) : null;
}

/**
 * Send a change to the CRM API. A refusal comes back with the server's own
 * sentence (a stale version, a reused key, a missing key), never as a throw.
 */
export async function crmSend<T = unknown>(
    url: string,
    method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    body: unknown,
    fallback: string,
): Promise<CrmSendResult<T>> {
    try {
        const res = await fetch(url, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const parsed = await res.json().catch(() => null);
        if (!res.ok) {
            return {
                ok: false,
                message: apiErrorMessage(parsed, fallback),
                status: res.status,
                reason: refusalReasonOf(parsed),
                details: refusalDetailsOf(parsed),
            };
        }
        return { ok: true, body: parsed as T };
    } catch {
        return { ok: false, message: fallback, status: 0, reason: null, details: null };
    }
}
