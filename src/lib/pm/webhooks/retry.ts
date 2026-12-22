/**
 * When a webhook delivery is tried again (Islestone module A37c; Islestone's
 * `src/lib/webhooks/retry.ts`, same licensor; its owner decision 656). Pure:
 * the caller passes the time and the randomness.
 *
 *   - Eight attempts over about 22 hours: at once, then 1 minute, 5, 15,
 *     1 hour, 3, 6 and 12 after the one before, each delay ±20 %.
 *   - Tried again: a network failure, a timeout, 408, 425, 429 and any 5xx.
 *     A 2xx succeeds; anything else is final, a refused URL and a redirect too.
 *   - A 429's `Retry-After` is honoured up to 6 hours.
 */

/** Attempts a delivery gets, the first included. */
export const WEBHOOK_MAX_ATTEMPTS = 8;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/**
 * The delay before attempt `n + 1` after attempt `n` (index `n - 1`), before
 * jitter: 1 minute, 5, 15, 1 hour, 3, 6 and 12. Seven delays for eight attempts.
 */
export const WEBHOOK_RETRY_DELAYS_MS: readonly number[] = [MINUTE_MS, 5 * MINUTE_MS, 15 * MINUTE_MS, HOUR_MS, 3 * HOUR_MS, 6 * HOUR_MS, 12 * HOUR_MS];

/** Each delay is moved by up to this share either way. */
export const WEBHOOK_RETRY_JITTER = 0.2;

/** The most a 429's `Retry-After` may hold the next attempt back. */
export const WEBHOOK_RETRY_AFTER_MAX_MS = 6 * HOUR_MS;

/** The codes an attempt that did not succeed ends with (`WebhookDeliveryFailure`, less the delivery's own). */
export type AttemptFailure = 'URL_REFUSED' | 'REDIRECT_REFUSED' | 'TIMED_OUT' | 'CONNECTION_FAILED' | 'HTTP_STATUS';

/** What an attempt's answer means for the delivery. */
export type AttemptVerdict = { kind: 'SUCCEEDED' } | { kind: 'RETRY'; failure: AttemptFailure } | { kind: 'FINAL'; failure: AttemptFailure };

/** Statuses tried again besides the 5xx. */
const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([408, 425, 429]);

/** An HTTP status's verdict. */
export function verdictOfStatus(status: number): AttemptVerdict {
    if (status >= 200 && status < 300) return { kind: 'SUCCEEDED' };
    if (RETRYABLE_STATUSES.has(status) || (status >= 500 && status < 600)) return { kind: 'RETRY', failure: 'HTTP_STATUS' };
    return { kind: 'FINAL', failure: 'HTTP_STATUS' };
}

/** A failure with no HTTP answer: a refused URL or redirect is final, a timeout or a connection failure is tried again. */
export function verdictOfFailure(failure: AttemptFailure): AttemptVerdict {
    if (failure === 'URL_REFUSED' || failure === 'REDIRECT_REFUSED') return { kind: 'FINAL', failure };
    if (failure === 'HTTP_STATUS') throw new Error('verdictOfFailure: an HTTP status has its own verdict');
    return { kind: 'RETRY', failure };
}

/**
 * The delay after attempt `attempt` (1-based) before the next, with jitter
 * from `random` in [0, 1): the schedule's delay times 0.8 to 1.2. `null` when
 * `attempt` was the last.
 */
export function retryDelayMs(attempt: number, random: number, retryAfterMs: number | null = null): number | null {
    if (!Number.isInteger(attempt) || attempt < 1) throw new Error(`retryDelayMs: attempt ${attempt} is not 1 or more`);
    if (attempt >= WEBHOOK_MAX_ATTEMPTS) return null;
    const base = WEBHOOK_RETRY_DELAYS_MS[attempt - 1]!;
    const r = Math.min(Math.max(random, 0), 1);
    const jittered = Math.round(base * (1 - WEBHOOK_RETRY_JITTER + 2 * WEBHOOK_RETRY_JITTER * r));
    if (retryAfterMs === null || !(retryAfterMs > 0)) return jittered;
    return Math.max(jittered, Math.min(retryAfterMs, WEBHOOK_RETRY_AFTER_MAX_MS));
}

/**
 * A `Retry-After` header as milliseconds from `now`: delay-seconds or an HTTP
 * date (RFC 9110 §10.2.3). `null` for anything else, an empty value or a time
 * already past.
 */
export function parseRetryAfter(value: string | null, now: Date): number | null {
    if (value === null) return null;
    const v = value.trim();
    if (/^\d{1,9}$/.test(v)) {
        const ms = Number(v) * 1000;
        return ms > 0 ? ms : null;
    }
    if (!/[a-z]/i.test(v)) return null;
    const at = Date.parse(v);
    if (Number.isNaN(at)) return null;
    const ms = at - now.getTime();
    return ms > 0 ? ms : null;
}
