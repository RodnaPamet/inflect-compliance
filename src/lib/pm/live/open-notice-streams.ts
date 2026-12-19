/**
 * The PM module's change-notice streams THIS PROCESS holds open, their caps,
 * and the closer the shutdown calls (Islestone; module map, F2d; Islestone's
 * owner decisions 425, 437 and 439).
 *
 * A stream is an open `text/event-stream` response in the app process, held
 * in memory and written by the one route that opens it. There is no query
 * that says which streams this process holds, so the registry is the record:
 * the caps count it (10 per person per workspace, 500 per workspace, 2,000
 * per process), the 60-second re-check walks it, and the shutdown closes it
 * through the closer registered below (`registerStreamCloser`: Platform's
 * shutdown cannot import a module's code).
 *
 * Bounded, idempotent, never throws: there is no await here at all. Each
 * stream's `close` sends `event: end` with its reason, then ends the
 * response.
 *
 * Copied from Islestone (`src/lib/live/open-notice-streams.ts`, itself
 * adapted from this repository's `src/lib/agentic/open-run-streams.ts`), same
 * licensor.
 */
import { logger } from '@/lib/observability/logger';
import { registerStreamCloser } from '@/lib/observability/stream-shutdown-registry';

/** Why the server ended a stream: the `reason` of its `event: end`. */
export type StreamEndReason = 'access' | 'renew' | 'restart' | 'resync';

export interface OpenNoticeStream {
    readonly id: string;
    readonly tenantId: string;
    readonly userId: string;
    /** End the stream with a reason; idempotent; never throws to the caller it may. */
    close(reason: StreamEndReason): void;
}

/** Decision 437's caps; H4 sets the final values. */
export const NOTICE_STREAM_CAPS = { perPerson: 10, perWorkspace: 500, perProcess: 2_000 } as const;

export type StreamCapRefusal = 'person' | 'workspace' | 'process';

/**
 * Insertion-ordered so a shutdown closes the oldest first. `Set` rather than
 * an array because `untrack` runs once per stream on the ordinary path (the
 * client went away) and must not be O(n) in the number of streams.
 */
const open = new Set<OpenNoticeStream>();
const perWorkspace = new Map<string, number>();
const perPerson = new Map<string, number>();

const personKey = (tenantId: string, userId: string) => `${tenantId}\u0000${userId}`;

function bump(map: Map<string, number>, key: string, by: 1 | -1): void {
    const next = (map.get(key) ?? 0) + by;
    if (next <= 0) map.delete(key);
    else map.set(key, next);
}

/** Which cap a new stream for this person would exceed, if any (checked before the stream opens). */
export function streamCapRefusal(tenantId: string, userId: string, caps: { perPerson: number; perWorkspace: number; perProcess: number } = NOTICE_STREAM_CAPS): StreamCapRefusal | null {
    if (open.size >= caps.perProcess) return 'process';
    if ((perWorkspace.get(tenantId) ?? 0) >= caps.perWorkspace) return 'workspace';
    if ((perPerson.get(personKey(tenantId, userId)) ?? 0) >= caps.perPerson) return 'person';
    return null;
}

export function trackNoticeStream(stream: OpenNoticeStream): void {
    if (open.has(stream)) return;
    open.add(stream);
    bump(perWorkspace, stream.tenantId, 1);
    bump(perPerson, personKey(stream.tenantId, stream.userId), 1);
}

export function untrackNoticeStream(stream: OpenNoticeStream): void {
    if (!open.delete(stream)) return;
    bump(perWorkspace, stream.tenantId, -1);
    bump(perPerson, personKey(stream.tenantId, stream.userId), -1);
}

export function openNoticeStreamCount(): number {
    return open.size;
}

/** The open streams of one workspace (the fan-out and the re-check read them), oldest first. */
export function openNoticeStreamsOf(tenantId: string): OpenNoticeStream[] {
    const out: OpenNoticeStream[] = [];
    for (const s of open) if (s.tenantId === tenantId) out.push(s);
    return out;
}

/** The workspaces with at least one open stream. */
export function workspacesWithOpenStreams(): string[] {
    return [...perWorkspace.keys()];
}

/** @internal test seam: the module state is process-global. */
export function _resetOpenNoticeStreamsForTesting(): void {
    open.clear();
    perWorkspace.clear();
    perPerson.clear();
}

export const CLOSE_NOTICE_STREAMS_STAGE = 'closeOpenNoticeStreams';

/**
 * Close every stream this process holds, with `reason`. Returns how many it
 * closed, so the shutdown log says something a reader can check against the
 * gauge.
 *
 * A `close` that throws is logged and the sweep continues: one torn-down
 * controller must not leave the remaining streams hanging.
 */
export function closeOpenNoticeStreams(reason: StreamEndReason = 'restart'): { closed: number; failed: number } {
    let closed = 0;
    let failed = 0;
    // The snapshot bounds the sweep to the streams open when it began: a
    // `Set` iterator visits an element ADDED during the iteration, so a
    // stream opened meanwhile would be swept in the same pass.
    for (const stream of [...open]) {
        try {
            stream.close(reason);
            closed++;
        } catch (err) {
            failed++;
            logger.warn('closing a PM change-notice stream threw', {
                component: 'pm-live',
                error: err instanceof Error ? err.message : String(err),
            });
        }
        untrackNoticeStream(stream);
    }
    if (closed > 0 || failed > 0) {
        logger.info('PM change-notice streams closed', { component: 'pm-live', closed, failed, reason });
    }
    return { closed, failed };
}

// The shutdown's stream stage ends this process's streams with `restart`.
registerStreamCloser('pm-change-notices', () => closeOpenNoticeStreams('restart'));
