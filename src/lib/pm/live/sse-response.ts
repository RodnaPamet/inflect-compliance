/**
 * The Server-Sent Events response behind the PM module's change-notice stream
 * (Islestone; module map, F2d; Islestone's owner decisions 424 and 426).
 *
 * The route resolves WHO is listening; this builds the stream: the first
 * byte, `retry:`, the heartbeat, the headers, and the teardown on abort, on
 * cancel and on a failed write. It knows nothing of notices: the caller's
 * `open` receives a channel to write events to and returns its own teardown,
 * which runs exactly once whichever way the stream ends.
 *
 * Copied from Islestone (`src/lib/live/sse-response.ts`, itself adapted from
 * this repository's `src/lib/notifications/notification-sse.ts`), same
 * licensor.
 */

/** The heartbeat's interval: a comment line that keeps proxies from timing the stream out. */
export const HEARTBEAT_INTERVAL_MS = 25_000;

const encoder = new TextEncoder();

export interface SseChannel {
    /** Write one event (`event:` omitted for the default `message`); a no-op once closed. */
    send(event: string | undefined, data: string): void;
    /** End the stream: an optional last event, then the close. Idempotent. */
    close(last?: { event: string; data: string }): void;
    readonly closed: boolean;
}

export interface SseOptions {
    signal: AbortSignal;
    /** The `retry:` the client waits before reconnecting, in milliseconds. */
    retryMs: number;
    heartbeatMs?: number;
    /** Start writing; returns the teardown that runs once when the stream ends. */
    open(channel: SseChannel): () => void;
}

function frame(event: string | undefined, data: string): string {
    // One `data:` line per line of the payload (SSE's wire format); our
    // payloads are single-line JSON, so this is one line.
    const lines = data.split('\n').map((l) => `data: ${l}`).join('\n');
    return `${event ? `event: ${event}\n` : ''}${lines}\n\n`;
}

export function sseResponse(opts: SseOptions): Response {
    const { signal } = opts;
    // Hoisted out of `start` so `cancel` can reach it: the two are sibling
    // methods of the same source object and do not share `start`'s scope.
    let teardown: (() => void) | undefined;

    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            // TWO flags, because one carried two meanings and that was the
            // leak (inflect #5624). `closed` means "do not enqueue"; `torn`
            // means "the heartbeat and the caller's teardown have run". A
            // failed enqueue set the single old flag, and cleanup read it as
            // the second meaning and returned before clearing the interval.
            let closed = false;
            let torn = false;
            let heartbeat: ReturnType<typeof setInterval> | undefined;
            let release: (() => void) | undefined;

            // A `function` declaration, not a `const` arrow, because it is
            // hoisted: the first `safeEnqueue` below runs before this point,
            // and reaching a TDZ ReferenceError from the catch would break
            // exactly the failure path it exists for.
            function cleanup(): void {
                if (torn) return;
                torn = true;
                closed = true;
                if (heartbeat !== undefined) clearInterval(heartbeat);
                heartbeat = undefined;
                const r = release;
                release = undefined;
                try {
                    r?.();
                } catch {
                    // The caller's teardown must not keep the response open.
                }
                signal.removeEventListener('abort', cleanup);
                try {
                    controller.close();
                } catch {
                    // Already closed or cancelled upstream: fine.
                }
            }
            teardown = cleanup;

            const safeEnqueue = (chunk: string) => {
                if (closed) return;
                try {
                    controller.enqueue(encoder.encode(chunk));
                } catch {
                    // The client went away mid-flush. Tear down rather than
                    // only record that we cannot write: this is the one path
                    // that reliably observes the disconnect.
                    cleanup();
                }
            };

            const channel: SseChannel = {
                send: (event, data) => safeEnqueue(frame(event, data)),
                close: (last) => {
                    if (last) safeEnqueue(frame(last.event, last.data));
                    cleanup();
                },
                get closed() {
                    return closed;
                },
            };

            // The first bytes: the reconnect delay, and a comment so the
            // client knows the channel is open (some browsers fire `onopen`
            // only once a byte has arrived).
            safeEnqueue(`retry: ${Math.max(0, Math.round(opts.retryMs))}\n: connected\n\n`);

            heartbeat = setInterval(() => safeEnqueue(': hb\n\n'), opts.heartbeatMs ?? HEARTBEAT_INTERVAL_MS);

            // The tab closed, navigated away or lost the network: Next
            // surfaces the TCP FIN as an `abort` on the request signal.
            signal.addEventListener('abort', cleanup);

            if (!closed) {
                try {
                    release = opts.open(channel);
                } catch (err) {
                    cleanup();
                    throw err;
                }
                // `open` may have closed the channel itself.
                if (torn) {
                    const r = release;
                    release = undefined;
                    r?.();
                }
            }

            // An ALREADY-aborted signal never fires the listener above, so a
            // request that died before the stream started would never be
            // cleaned up. Checked after registering; cleanup is idempotent.
            if (signal.aborted) cleanup();
        },

        // The consumer cancelled the stream without the request signal
        // aborting: a different way to lose the reader.
        cancel() {
            teardown?.();
        },
    });

    return new Response(stream, {
        status: 200,
        headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            // `no-transform` keeps a proxy from compressing or buffering the
            // stream; `X-Accel-Buffering` the same for nginx-like proxies.
            'Cache-Control': 'no-cache, no-transform',
            'X-Accel-Buffering': 'no',
            Connection: 'keep-alive',
        },
    });
}
