/**
 * The one request of a webhook delivery (Islestone module A37c; Islestone's
 * `src/app-layer/events/webhook-send.ts`, same licensor). A person typed the
 * URL, so it goes through the Platform's `safeFetch` and nothing else: https
 * only, every resolved address checked at the time of the request and the
 * connection pinned to it, no redirect followed. What it refuses is the
 * Platform's one policy, a self-hosted deployment's own allowlist included.
 *
 * Ten seconds an attempt. At most 1 KB of the response is read and dropped:
 * never stored, logged or returned.
 */
import { RedirectNotAllowedError, safeFetch, SsrfBlockedError, SsrfUnresolvableHostError } from '@/app-layer/automation/webhook-safety';
import { parseRetryAfter, type AttemptFailure } from '@/lib/pm/webhooks/retry';
import { WEBHOOK_LIMITS } from '@/lib/pm/webhooks/types';

export type WebhookSendResult = { kind: 'answered'; status: number; retryAfterMs: number | null } | { kind: 'failed'; failure: AttemptFailure };

/** Read at most `max` bytes of a body, then let it go. */
async function dropBody(res: Response, max: number): Promise<void> {
    const reader = res.body?.getReader();
    if (!reader) return;
    let read = 0;
    try {
        while (read < max) {
            const { done, value } = await reader.read();
            if (done) break;
            read += value.byteLength;
        }
    } catch {
        // The status is what counts; a body that breaks off changes nothing.
    } finally {
        await reader.cancel().catch(() => undefined);
    }
}

function isTimeout(err: unknown): boolean {
    if (!(err instanceof Error)) return false;
    if (err.name === 'TimeoutError' || err.name === 'AbortError') return true;
    const cause = (err as { cause?: unknown }).cause;
    return cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError');
}

/** POST one delivery's body with its headers. Never throws. */
export async function sendWebhookRequest(url: string, headers: Record<string, string>, body: string, now: Date): Promise<WebhookSendResult> {
    try {
        const res = await safeFetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(WEBHOOK_LIMITS.attemptTimeoutMs) });
        await dropBody(res, WEBHOOK_LIMITS.responseReadBytes);
        return { kind: 'answered', status: res.status, retryAfterMs: res.status === 429 ? parseRetryAfter(res.headers.get('retry-after'), now) : null };
    } catch (err) {
        // A name that does not resolve may be a resolver's bad night: tried again.
        if (err instanceof SsrfUnresolvableHostError) return { kind: 'failed', failure: 'CONNECTION_FAILED' };
        if (err instanceof SsrfBlockedError) return { kind: 'failed', failure: 'URL_REFUSED' };
        if (err instanceof RedirectNotAllowedError) return { kind: 'failed', failure: 'REDIRECT_REFUSED' };
        if (isTimeout(err)) return { kind: 'failed', failure: 'TIMED_OUT' };
        return { kind: 'failed', failure: 'CONNECTION_FAILED' };
    }
}
