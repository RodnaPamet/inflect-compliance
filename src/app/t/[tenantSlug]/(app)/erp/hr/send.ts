/**
 * One way to send a change to ERP's employment API and read its refusal
 * (Inflect Business P22). A refusal comes back with the server's own sentence
 * and reason code, never as a throw; `status` 0 means no answer arrived, so
 * whether the change happened is not known.
 *
 * Client-safe: `fetch` and the shared API error reader, nothing else.
 *
 * @module app/t/[tenantSlug]/(app)/erp/hr/send
 */
import { apiErrorMessage } from '@/lib/api-error';

/** The record moved since the page read it. */
export const HR_STALE_REASON = 'ERP_STALE_VERSION';

export type HrSendResult<T = unknown> =
    | { readonly ok: true; readonly body: T }
    | {
          readonly ok: false;
          readonly message: string;
          readonly status: number;
          readonly reason: string | null;
          readonly details: Readonly<Record<string, unknown>> | null;
      };

function refusalDetailsOf(body: unknown): Readonly<Record<string, unknown>> | null {
    const error = body && typeof body === 'object' ? (body as { error?: unknown }).error : null;
    const details = error && typeof error === 'object' ? (error as { details?: unknown }).details : null;
    return details && typeof details === 'object' && !Array.isArray(details) ? (details as Record<string, unknown>) : null;
}

export async function hrSend<T = unknown>(url: string, method: 'POST' | 'PUT' | 'PATCH', body: unknown, fallback: string): Promise<HrSendResult<T>> {
    try {
        const res = await fetch(url, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        const parsed: unknown = await res.json().catch(() => null);
        if (res.ok) return { ok: true, body: parsed as T };
        const details = refusalDetailsOf(parsed);
        const reason = details?.reason;
        return {
            ok: false,
            message: apiErrorMessage(parsed, fallback),
            status: res.status,
            reason: typeof reason === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(reason) ? reason : null,
            details,
        };
    } catch {
        return { ok: false, message: fallback, status: 0, reason: null, details: null };
    }
}
