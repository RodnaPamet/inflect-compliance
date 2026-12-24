/**
 * One way to send a change to the ERP API and read its refusal (Inflect
 * Business P15.3b): the ledger screens send journals, postings, discards and
 * reversals through it. A refusal comes back with the server's own sentence
 * and reason code, never as a throw.
 *
 * Client-safe: `fetch` and the shared API error reader, nothing else.
 */
import { apiErrorMessage } from '@/lib/api-error';

export type ErpSendResult<T> =
    | { ok: true; body: T }
    | {
          ok: false;
          message: string;
          status: number;
          /** The refusal's reason code, when the server gave one. */
          reason: string | null;
          /** The refusal's details (`error.details`). */
          details: Readonly<Record<string, unknown>> | null;
      };

function detailsOf(body: unknown): Readonly<Record<string, unknown>> | null {
    if (!body || typeof body !== 'object') return null;
    const error = (body as { error?: unknown }).error;
    if (!error || typeof error !== 'object') return null;
    const details = (error as { details?: unknown }).details;
    return details && typeof details === 'object' && !Array.isArray(details) ? (details as Record<string, unknown>) : null;
}

/** The reason code a refusal from the ERP API carries, if any. */
export function erpRefusalReasonOf(body: unknown): string | null {
    const reason = detailsOf(body)?.reason;
    return typeof reason === 'string' && /^[A-Z][A-Z_]{1,63}$/.test(reason) ? reason : null;
}

/** Send a change to the ERP API. A change to a record that is edited in place is a PATCH, a setting a PUT. */
export async function erpSend<T = unknown>(url: string, body: unknown, fallback: string, method: 'POST' | 'PATCH' | 'PUT' = 'POST'): Promise<ErpSendResult<T>> {
    try {
        const res = await fetch(url, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        const parsed = await res.json().catch(() => null);
        if (!res.ok) {
            return { ok: false, message: apiErrorMessage(parsed, fallback), status: res.status, reason: erpRefusalReasonOf(parsed), details: detailsOf(parsed) };
        }
        return { ok: true, body: parsed as T };
    } catch {
        return { ok: false, message: fallback, status: 0, reason: null, details: null };
    }
}
