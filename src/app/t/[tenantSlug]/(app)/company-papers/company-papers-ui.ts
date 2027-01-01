/** What the company papers screens share: how a state looks, and one way to send a change. */
import type { PaperState } from '@/lib/company-papers/standing';
import { apiErrorMessage } from '@/lib/api-error';

export const PAPER_STATE_VARIANT: Readonly<Record<PaperState, 'error' | 'warning' | 'success' | 'neutral'>> = {
    OVERDUE: 'error',
    NO_TASK: 'warning',
    NO_DATE: 'warning',
    DUE_SOON: 'warning',
    // Never the colour of success: a date that has not come says nothing about the paper.
    ON_TIME: 'neutral',
    NOT_APPLICABLE: 'neutral',
};

/** Send a change; the server's own sentence comes back with a refusal. */
export async function sendPapers<T>(url: string, method: 'POST' | 'PUT', body: unknown, fallback: string): Promise<{ ok: true; body: T } | { ok: false; message: string }> {
    try {
        const res = await fetch(url, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const parsed: unknown = await res.json().catch(() => null);
        return res.ok ? { ok: true, body: parsed as T } : { ok: false, message: apiErrorMessage(parsed, fallback) };
    } catch {
        return { ok: false, message: fallback };
    }
}
