/**
 * The MCP `subscriptions/listen` streams THIS PROCESS holds open (#6121), and
 * the SIGTERM stage that ends them gracefully.
 *
 * Process-local for the reason `open-run-streams.ts` gives: which pod holds a
 * stream is not in the database. Two jobs:
 *
 *   - **A per-key cap.** A key may hold `MAX_OPEN_LISTEN_STREAMS_PER_KEY` open
 *     at once in a process; each one polls through the gated read path, so an
 *     unbounded number would be an unbounded number of reads.
 *   - **A graceful end on shutdown.** Each stream registers a close that sends
 *     the listen request's own result (the specification's "subscription closed
 *     gracefully") before closing, so a client re-opens at once against the
 *     next pod rather than treating a dead socket as an error.
 *
 * Bounded, idempotent, never throws: the contract every shutdown stage keeps.
 */
import { logger } from '@/lib/observability/logger';

export const MAX_OPEN_LISTEN_STREAMS_PER_KEY = 3;

type CloseFn = () => void;

const open = new Map<CloseFn, string>();

/** Register a stream for `apiKeyId`; `false` when the key already holds the maximum. */
export function trackListenStream(apiKeyId: string, close: CloseFn): boolean {
    let held = 0;
    for (const key of open.values()) if (key === apiKeyId) held++;
    if (held >= MAX_OPEN_LISTEN_STREAMS_PER_KEY) return false;
    open.set(close, apiKeyId);
    return true;
}

export function untrackListenStream(close: CloseFn): void {
    open.delete(close);
}

export function openListenStreamCount(): number {
    return open.size;
}

/** @internal test seam — the module state is process-global. */
export function _resetOpenListenStreamsForTesting(): void {
    open.clear();
}

/** End every stream gracefully. A close that throws is logged and the sweep goes on. */
export function closeOpenListenStreams(): { closed: number; failed: number } {
    let closed = 0;
    let failed = 0;
    for (const close of [...open.keys()]) {
        open.delete(close);
        try {
            close();
            closed++;
        } catch (err) {
            failed++;
            logger.warn('shutdown: closing an MCP listen stream threw', {
                component: 'mcp-subscriptions',
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
    return { closed, failed };
}
