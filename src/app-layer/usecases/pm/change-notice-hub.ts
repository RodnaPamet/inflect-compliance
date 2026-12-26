/**
 * The PM module's change-notice hub, one per app process (Islestone; module
 * map, F2d; Islestone's owner decisions 424, 425, 431 and 439).
 *
 * It holds the process's one Redis subscriber to every workspace's channel
 * (`pm:notices:*`), started by the first stream, and fans each notice out to
 * the open streams of its workspace through the per-subscriber filter
 * (`noticeReaches`). An `access` notice for a stream's own person ends that
 * stream. Every minute it re-checks each workspace's streams
 * (`recheckChangeNoticeStreams`), and every 15 minutes a stream ends with
 * `renew` so the client reconnects through the route's sign-in check. After
 * the subscriber reconnects, every stream is told its notices may have gaps
 * (`resync-all`).
 *
 * Server-only. Adapted from Islestone (`src/app-layer/live/change-notice-hub.ts`).
 */
import { env } from '@/env';
import { seesProject } from '@/app-layer/policies/pm/project-visibility';
import type { ChangeNotice } from '@/lib/pm/live/notice-schema';
import { noticeReaches, type NoticeViewer } from '@/lib/pm/live/notice-filter';
import { subscribeToChangeNotices, type NoticeSubscription } from '@/lib/pm/live/notice-subscriber';
import {
    openNoticeStreamsOf,
    trackNoticeStream,
    untrackNoticeStream,
    workspacesWithOpenStreams,
    type OpenNoticeStream,
    type StreamEndReason,
} from '@/lib/pm/live/open-notice-streams';
import type { SseChannel } from '@/lib/pm/live/sse-response';
import { recordPmNotices } from '@/lib/pm/live/metrics';
import { logger } from '@/lib/observability/logger';

import { recheckChangeNoticeStreams, type StreamHolder } from './change-notice-stream';

export const RECHECK_INTERVAL_MS = 60_000;
/** A stream renews after this long, so a revoked sign-in session is refused at the reconnect. */
export const STREAM_LIFETIME_MS = 15 * 60 * 1000;

/** The `retry:` a stream sends: one to five seconds, so a release's reconnects spread (decision 431). */
export function reconnectDelayMs(random: () => number = Math.random): number {
    return 1_000 + Math.floor(random() * 4_000);
}

interface HubStream extends OpenNoticeStream {
    readonly holder: StreamHolder;
    write(event: string, data: string): void;
}

type Subscribe = (onNotice: (tenantId: string, notice: ChangeNotice) => void, onReconnect: () => void) => NoticeSubscription | null;

const defaultSubscribe: Subscribe = (onNotice, onReconnect) => {
    if (!env.REDIS_URL) return null;
    return subscribeToChangeNotices(env.REDIS_URL, onNotice, {
        connectionName: 'inflect-pm-notices',
        component: 'pm-live',
        onReconnect,
    });
};

let subscribe: Subscribe = defaultSubscribe;
let subscription: NoticeSubscription | null = null;
let subscribed = false;
let recheckTimer: ReturnType<typeof setInterval> | undefined;
let nextId = 0;

function ensureRunning(): void {
    if (!subscribed) {
        subscribed = true;
        try {
            subscription = subscribe(deliverChangeNotice, resyncAllStreams);
            subscription?.ready.catch((err: unknown) => {
                logger.warn('PM change-notice subscription did not start; streams carry heartbeats only', {
                    component: 'pm-live',
                    error: err instanceof Error ? err.message : String(err),
                });
            });
        } catch (err) {
            logger.warn('PM change-notice subscription did not start; streams carry heartbeats only', {
                component: 'pm-live',
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
    if (!recheckTimer) {
        recheckTimer = setInterval(() => void recheckOpenStreams(), RECHECK_INTERVAL_MS);
        recheckTimer.unref?.();
    }
}

/**
 * Register an open stream: written to by the fan-out, ended by an `access`
 * notice, the re-check, its 24-hour life or the shutdown stage. Returns the
 * teardown the SSE writer runs when the stream ends, whichever way.
 */
export function attachChangeNoticeStream(tenantId: string, holder: StreamHolder, channel: SseChannel): () => void {
    ensureRunning();
    const id = `s${(nextId += 1)}`;
    let ended = false;
    const stream: HubStream = {
        id,
        tenantId,
        userId: holder.viewer.userId,
        holder,
        write: (event, data) => channel.send(event, data),
        close(reason: StreamEndReason) {
            if (ended) return;
            ended = true;
            channel.close({ event: 'end', data: JSON.stringify({ reason }) });
        },
    };
    trackNoticeStream(stream);
    const lifetime = setTimeout(() => stream.close('renew'), STREAM_LIFETIME_MS);
    lifetime.unref?.();
    channel.send('ready', '{}');
    return () => {
        clearTimeout(lifetime);
        ended = true;
        untrackNoticeStream(stream);
    };
}

/**
 * A notice as a browser is sent it. The project of a page or a view is for
 * `noticeReaches` alone, so it stays here: the tab has no use for it, and one opened
 * before 8.4b reads a notice strictly and would drop it. An item that was moved names
 * two projects, and reaches whoever sees either: only the one they see is named.
 */
function forTheTab(notice: ChangeNotice, viewer: NoticeViewer): ChangeNotice {
    if (notice.kind === 'page' || notice.kind === 'savedView') {
        const { projectId: _stays, ...rest } = notice;
        return rest;
    }
    if (notice.kind !== 'workItem' || !notice.fromProjectId) return notice;
    const { fromProjectId, ...rest } = notice;
    const seen = [notice.projectId, fromProjectId].filter((id) => seesProject(viewer.visibility, id));
    return seen.length === 2 ? notice : { ...rest, projectId: seen[0] ?? notice.projectId };
}

/** Fan one notice out to the open streams of its workspace (the subscriber's callback). */
export function deliverChangeNotice(tenantId: string, notice: ChangeNotice): void {
    const streams = openNoticeStreamsOf(tenantId) as HubStream[];
    if (streams.length === 0) return;
    let written = 0;
    for (const s of streams) {
        if (notice.kind === 'access' && notice.userId === s.userId) {
            s.close('access');
            continue;
        }
        if (!noticeReaches(notice, s.holder.viewer)) continue;
        s.write('notice', JSON.stringify(forTheTab(notice, s.holder.viewer)));
        written += 1;
    }
    if (written > 0) recordPmNotices(notice.kind, 'written', written);
}

/** The subscriber came back: tell every open stream its notices may have gaps. */
export function resyncAllStreams(): void {
    let n = 0;
    for (const tenantId of workspacesWithOpenStreams()) {
        for (const s of openNoticeStreamsOf(tenantId) as HubStream[]) {
            s.write('resync-all', '{}');
            n += 1;
        }
    }
    if (n > 0) logger.info('PM change-notice streams told to revalidate after a resubscribe', { component: 'pm-live', streams: n });
}

/** The 60-second re-check: one statement per workspace with open streams. */
export async function recheckOpenStreams(): Promise<{ checked: number; ended: number }> {
    let checked = 0;
    let ended = 0;
    for (const tenantId of workspacesWithOpenStreams()) {
        const streams = openNoticeStreamsOf(tenantId) as HubStream[];
        try {
            // guardrail-allow: n+1 — one re-check per workspace with open streams, by design (Islestone's ADR 0005 §4).
            const verdicts = await recheckChangeNoticeStreams(tenantId, streams.map((s) => s.holder));
            streams.forEach((s, i) => {
                checked += 1;
                if (verdicts[i] !== 'ok') {
                    s.close('access');
                    ended += 1;
                }
            });
        } catch (err) {
            logger.warn('PM change-notice re-check failed; the next minute tries again', {
                component: 'pm-live',
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
    return { checked, ended };
}

/** @internal test seam: replace the subscriber, and forget the running state. */
export function _resetChangeNoticeHubForTesting(fake?: Subscribe): void {
    if (recheckTimer) clearInterval(recheckTimer);
    recheckTimer = undefined;
    void subscription?.close();
    subscription = null;
    subscribed = false;
    subscribe = fake ?? defaultSubscribe;
}
