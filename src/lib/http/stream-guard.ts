/**
 * Keeps an open stream tied to the authority that opened it.
 *
 * A request is authorized when it arrives. A `text/event-stream` response then
 * lives for minutes, during which the session can be revoked, the membership
 * end or the key be withdrawn, and nothing on the ordinary request path looks
 * at a response that is already open. So every long-lived stream holds one of
 * these, and three things follow from it:
 *
 *   - NOTHING IS DELIVERED ON AN OLD VERDICT. `deliver` and `admitted` ask
 *     `stillAllowed` again once the last answer is older than
 *     `STREAM_VERDICT_MS`. A burst shares one question, and what waited for
 *     the answer is written in order.
 *   - AN IDLE STREAM IS ASKED ABOUT TOO, every `STREAM_RECHECK_INTERVAL_MS`,
 *     so a refused reader does not hold a connection open for the next event.
 *   - NO STREAM OUTLIVES `STREAM_LIFETIME_MS`. The reader opens a new one and
 *     passes every gate again, including the ones only a request passes.
 *
 * An answer that cannot be read ends the stream, as a refusal does: the
 * authority is not assumed to stand because the database did not say.
 *
 * WHAT ONE STREAM COSTS: one `stillAllowed` a minute while idle, plus at most
 * one per `STREAM_VERDICT_MS` in which something is delivered.
 */
import { logger } from '@/lib/observability/logger';

export const STREAM_RECHECK_INTERVAL_MS = 60_000;
/** How long one answer stands. Also the longest a revoked reader can still be sent something. */
export const STREAM_VERDICT_MS = 5_000;
export const STREAM_LIFETIME_MS = 15 * 60_000;

/** `refused`: no longer allowed. `unverified`: it could not be asked. `expired`: the lifetime. */
export type StreamEndReason = 'refused' | 'unverified' | 'expired';

export interface StreamGuard {
    /** May the reader still be sent something? False once the stream has ended. */
    admitted(): Promise<boolean>;
    /** Run `write` now when the last answer stands, else once a new one admits it; dropped on a refusal. */
    deliver(write: () => void): void;
    /** Resolves when nothing passed to `deliver` is waiting for an answer. */
    settled(): Promise<void>;
    /** The stream is over: stop asking, drop what waits. Safe to call more than once. */
    stop(): void;
}

export function guardStream(options: {
    /** Is the authority the stream was opened with still in force? */
    stillAllowed: () => Promise<boolean>;
    /** Called at most once, with everything already stopped. The caller closes its stream. */
    onEnd: (reason: StreamEndReason) => void;
    /** Names the stream in the log line for an unreadable answer. */
    stream: string;
}): StreamGuard {
    // The request that opened the stream was authorized a moment ago.
    let confirmedAt = Date.now();
    let over = false;
    let asking: Promise<boolean> | null = null;
    let draining: Promise<void> | null = null;
    const waiting: Array<() => void> = [];

    const stop = () => {
        over = true;
        waiting.length = 0;
        clearInterval(recheck);
        clearTimeout(lifetime);
    };

    const end = (reason: StreamEndReason) => {
        if (over) return;
        stop();
        options.onEnd(reason);
    };

    const ask = async (): Promise<boolean> => {
        // Dated from the question, not the answer: a change made while it was
        // being answered is one the answer may not have seen.
        const askedAt = Date.now();
        try {
            if (await options.stillAllowed()) confirmedAt = askedAt;
            else end('refused');
        } catch (err) {
            logger.warn('stream: authority could not be re-read, closing', {
                component: 'stream-guard',
                stream: options.stream,
                error: err instanceof Error ? err.message : String(err),
            });
            end('unverified');
        }
        asking = null;
        return !over;
    };

    const stands = () => Date.now() - confirmedAt < STREAM_VERDICT_MS;

    const admitted = async (): Promise<boolean> => {
        if (over) return false;
        if (stands()) return true;
        asking ??= ask();
        return asking;
    };

    const drain = async (): Promise<void> => {
        const ok = await admitted();
        draining = null;
        if (ok) for (const write of waiting.splice(0)) write();
    };

    // Neither timer may be what keeps the process alive.
    const recheck = setInterval(() => void admitted(), STREAM_RECHECK_INTERVAL_MS);
    recheck.unref?.();
    const lifetime = setTimeout(() => end('expired'), STREAM_LIFETIME_MS);
    lifetime.unref?.();

    return {
        admitted,
        deliver(write) {
            if (over) return;
            if (!draining && stands()) return write();
            waiting.push(write);
            draining ??= drain();
        },
        settled: () => draining ?? Promise.resolve(),
        stop,
    };
}
