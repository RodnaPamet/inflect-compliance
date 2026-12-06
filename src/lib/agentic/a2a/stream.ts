/**
 * A2A STREAMING (#6123, PR 1): the `text/event-stream` answer to
 * `message/stream` and `tasks/resubscribe` (v1.0: `SendStreamingMessage`,
 * `SubscribeToTask`), and the streams this process holds open.
 *
 * ## What a stream reports
 *
 * Only what `tasks/get` would, at the moment it changes (owner decision,
 * 2026-12-06): the stream reads the run's status every `A2A_STREAM_POLL_MS`,
 * and when the status moves it builds the task exactly as `tasks/get` answers
 * it, passes it through the egress guard and sends it as one SSE event. A run
 * that ends sends its final state and closes the stream. Nothing here builds a
 * task; the caller's `emit` does, so the two answers cannot drift.
 *
 * ## The receipt rides in the SSE `id:` field
 *
 * A pinned peer's every event carries its own signed RESULT receipt, over that
 * event's exact `data:` bytes, encoded as the response-header receipt is and
 * sent as the event's `id:` (owner decision, 2026-12-06). base64url carries no
 * newline, so the field cannot break the event. Each receipt is kept write-once
 * as an OUTBOUND `PeerAgentMessage`, as every other answer's is. A host
 * consumer's events carry no `id:`: it has no key and verifies nothing (R25).
 *
 * ## Bounds
 *
 *   - `MAX_OPEN_A2A_STREAMS_PER_PRINCIPAL` per peer or host consumer, per
 *     process. A slot is RESERVED before a run starts, so a refused stream
 *     starts nothing.
 *   - `A2A_STREAM_MAX_MS`: a stream that has run this long closes, and the
 *     caller resubscribes. A run waiting on a person can wait for days.
 *   - Before every event the caller's `stillAdmitted` is asked again: a peer
 *     killed or a credential revoked mid-stream ends the stream with nothing
 *     more sent, as `tasks/get` would then be refused.
 *   - A keep-alive comment every `A2A_STREAM_KEEPALIVE_MS`.
 *   - Shutdown (stage 3d) closes every stream; the client resubscribes against
 *     the next pod.
 *
 * Process-local, as `open-subscriptions.ts` is: which pod holds a stream is
 * not in the database.
 */
import { logger } from '@/lib/observability/logger';

export const MAX_OPEN_A2A_STREAMS_PER_PRINCIPAL = 2;
export const A2A_STREAM_POLL_MS = 2_000;
export const A2A_STREAM_KEEPALIVE_MS = 15_000;
export const A2A_STREAM_MAX_MS = 10 * 60_000;

export const A2A_SSE_HEADERS: Readonly<Record<string, string>> = {
    'content-type': 'text/event-stream',
    'cache-control': 'no-store',
    // A buffering proxy would hold the events back.
    'x-accel-buffering': 'no',
};

type CloseFn = () => void;

/** A reserved stream slot. `release` is idempotent. */
export interface A2aStreamSlot {
    readonly principalKey: string;
    /** Register the close the shutdown sweep calls. */
    setClose(close: CloseFn): void;
    release(): void;
}

interface SlotEntry {
    readonly principalKey: string;
    close: CloseFn | null;
}

const open = new Set<SlotEntry>();

/**
 * Reserve a stream slot for `principalKey` (`peer:<id>` or `host:<id>`), or
 * `null` when it already holds the maximum.
 */
export function reserveA2aStream(principalKey: string): A2aStreamSlot | null {
    let held = 0;
    for (const e of open) if (e.principalKey === principalKey) held++;
    if (held >= MAX_OPEN_A2A_STREAMS_PER_PRINCIPAL) return null;
    const entry: SlotEntry = { principalKey, close: null };
    open.add(entry);
    return {
        principalKey,
        setClose(close) {
            entry.close = close;
        },
        release() {
            open.delete(entry);
        },
    };
}

export function openA2aStreamCount(): number {
    return open.size;
}

/** @internal test seam — the module state is process-global. */
export function _resetOpenA2aStreamsForTesting(): void {
    open.clear();
}

/** End every stream. A close that throws is logged and the sweep goes on. Never throws. */
export function closeOpenA2aStreams(): { closed: number; failed: number } {
    let closed = 0;
    let failed = 0;
    for (const entry of [...open]) {
        open.delete(entry);
        try {
            entry.close?.();
            closed++;
        } catch (err) {
            failed++;
            logger.warn('shutdown: closing an A2A stream threw', {
                component: 'a2a-stream',
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
    return { closed, failed };
}

/** One SSE event: its `data:` bytes, and the `id:` (a peer's receipt) when there is one. */
export interface A2aStreamEvent {
    readonly data: string;
    readonly id?: string;
}

/** The SSE framing of one event. `data` is one line of JSON; `id` is base64url. */
export function sseEvent(event: A2aStreamEvent): string {
    if (/[\r\n]/.test(event.data) || (event.id !== undefined && /[\r\n\0]/.test(event.id))) {
        throw new Error('a2a stream: an event field may not carry a line break');
    }
    return `${event.id === undefined ? '' : `id: ${event.id}\n`}data: ${event.data}\n\n`;
}

export interface A2aStreamSource {
    /** The run's current status, read fresh. `null` when the run is gone. */
    readStatus(): Promise<string | null>;
    /** Whether the status is final: the stream sends it and closes. */
    isTerminal(status: string): boolean;
    /** Whether the caller may still be told anything. Asked before every event. */
    stillAdmitted(): Promise<boolean>;
    /** Build, guard and (for a peer) sign the event for this status. */
    emit(status: string): Promise<A2aStreamEvent>;
}

export interface A2aStreamClock {
    readonly now: () => number;
    readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
}

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
        if (signal.aborted) return resolve();
        const timer = setTimeout(done, ms);
        function done() {
            clearTimeout(timer);
            signal.removeEventListener('abort', done);
            resolve();
        }
        signal.addEventListener('abort', done, { once: true });
    });
}

const SYSTEM_CLOCK: A2aStreamClock = { now: () => Date.now(), sleep: abortableSleep };

/**
 * The stream loop: an event now, then one each time the status moves, until
 * the run ends, the caller is no longer admitted, the duration runs out, or
 * `signal` aborts. Exported for its unit test; `a2aStreamResponseBody` is
 * what the endpoint uses.
 */
export async function runA2aStream(
    source: A2aStreamSource,
    sink: { readonly send: (chunk: string) => void; readonly signal: AbortSignal },
    clock: A2aStreamClock = SYSTEM_CLOCK,
): Promise<'TERMINAL' | 'NOT_ADMITTED' | 'RUN_GONE' | 'MAX_DURATION' | 'ABORTED'> {
    const started = clock.now();
    let lastSent: string | null = null;
    let lastWrite = started;
    while (!sink.signal.aborted) {
        const status = await source.readStatus();
        if (sink.signal.aborted) return 'ABORTED';
        if (status === null) return 'RUN_GONE';
        if (status !== lastSent) {
            if (!(await source.stillAdmitted())) return 'NOT_ADMITTED';
            const event = await source.emit(status);
            if (sink.signal.aborted) return 'ABORTED';
            sink.send(sseEvent(event));
            lastSent = status;
            lastWrite = clock.now();
            if (source.isTerminal(status)) return 'TERMINAL';
        }
        if (clock.now() - started >= A2A_STREAM_MAX_MS) return 'MAX_DURATION';
        if (clock.now() - lastWrite >= A2A_STREAM_KEEPALIVE_MS) {
            sink.send(':\n\n');
            lastWrite = clock.now();
        }
        await clock.sleep(A2A_STREAM_POLL_MS, sink.signal);
    }
    return 'ABORTED';
}

/**
 * The response body. Takes ownership of `slot`: it is released when the
 * stream ends, however it ends.
 */
export function a2aStreamResponseBody(options: {
    readonly slot: A2aStreamSlot;
    readonly source: A2aStreamSource;
    readonly requestSignal?: AbortSignal;
    readonly onEnd?: (outcome: string) => void;
}): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    const stop = new AbortController();
    let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
    let finished = false;

    const finish = () => {
        if (finished) return;
        finished = true;
        stop.abort();
        options.slot.release();
        options.requestSignal?.removeEventListener('abort', finish);
        try {
            controller?.close();
        } catch {
            /* already closed by the client */
        }
    };
    const write = (chunk: string) => {
        if (finished || !controller) return;
        try {
            controller.enqueue(encoder.encode(chunk));
        } catch {
            finish();
        }
    };
    options.slot.setClose(finish);
    if (options.requestSignal?.aborted) finish();
    else options.requestSignal?.addEventListener('abort', finish, { once: true });

    return new ReadableStream<Uint8Array>({
        start(c) {
            controller = c;
            if (finished) {
                try {
                    c.close();
                } catch {
                    /* closed */
                }
                return;
            }
            void runA2aStream(options.source, { send: write, signal: stop.signal })
                .then((outcome) => options.onEnd?.(outcome))
                .catch((err) => {
                    logger.warn('a2a: stream failed', {
                        component: 'a2a-stream',
                        error: err instanceof Error ? err.message : String(err),
                    });
                    options.onEnd?.('ERROR');
                })
                .finally(finish);
        },
        cancel() {
            finish();
        },
    });
}
