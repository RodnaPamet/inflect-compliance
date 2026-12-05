/**
 * The HTTP half of `subscriptions/listen` (#6121): a `text/event-stream`
 * response that carries `runListenStream`'s messages, one JSON-RPC message per
 * SSE `data:` event, with keep-alive comments between.
 *
 * The stream ends when the client closes it (the request's abort signal, or the
 * body's `cancel`), when the run ends it (bounded duration, or a gate refusal),
 * or when the process shuts down, which sends the graceful result first. After
 * any of those nothing more is written, and the per-stream timer is cleared.
 */
import { logger } from '@/lib/observability/logger';

import { trackListenStream, untrackListenStream } from './open-subscriptions';
import type { JsonRpcId, JsonRpcResponse } from './protocol';
import {
    abortableSleep,
    listenClosedResult,
    runListenStream,
    type ListenBaseline,
    type SubscriptionSource,
} from './subscriptions';

export const SSE_HEADERS: Readonly<Record<string, string>> = {
    'content-type': 'text/event-stream',
    'cache-control': 'no-store',
    // The specification asks for it: a buffering proxy would hold notifications back.
    'x-accel-buffering': 'no',
};

/**
 * Build the response, or `null` when this key already holds the most streams a
 * process allows (the route answers that as a JSON-RPC error).
 */
export function listenResponse(options: {
    id: JsonRpcId;
    apiKeyId: string;
    baseline: ListenBaseline;
    source: SubscriptionSource;
    requestSignal: AbortSignal;
    toRpcError: (err: unknown) => JsonRpcResponse;
}): Response | null {
    const encoder = new TextEncoder();
    const stop = new AbortController();
    let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
    let finished = false;

    const write = (chunk: string) => {
        if (finished || !controller) return;
        try {
            controller.enqueue(encoder.encode(chunk));
        } catch {
            // The client has gone; the abort below stops the run.
            finish();
        }
    };
    const finish = () => {
        if (finished) return;
        finished = true;
        stop.abort();
        untrackListenStream(shutdownClose);
        options.requestSignal.removeEventListener('abort', finish);
        try {
            controller?.close();
        } catch {
            /* already closed by the client */
        }
    };
    // Shutdown: the graceful result, then the end.
    const shutdownClose = () => {
        write(`data: ${JSON.stringify(listenClosedResult(options.id))}\n\n`);
        finish();
    };

    if (!trackListenStream(options.apiKeyId, shutdownClose)) return null;
    if (options.requestSignal.aborted) {
        untrackListenStream(shutdownClose);
        return null;
    }
    options.requestSignal.addEventListener('abort', finish, { once: true });

    const body = new ReadableStream<Uint8Array>({
        start(c) {
            controller = c;
            void runListenStream(
                options.id,
                options.baseline,
                options.source,
                {
                    send: (message) => write(`data: ${JSON.stringify(message)}\n\n`),
                    comment: () => write(':\n\n'),
                    sleep: abortableSleep,
                    now: () => Date.now(),
                    signal: stop.signal,
                },
                options.toRpcError,
            )
                .catch((err) => {
                    logger.warn('mcp: listen stream failed', {
                        component: 'mcp-subscriptions',
                        error: err instanceof Error ? err.message : String(err),
                    });
                })
                .finally(finish);
        },
        cancel() {
            finish();
        },
    });

    return new Response(body, { status: 200, headers: SSE_HEADERS });
}
