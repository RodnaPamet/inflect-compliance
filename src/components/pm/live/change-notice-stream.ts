/**
 * The tab's change-notice stream client (Islestone module A28a; Islestone's
 * `src/components/live/change-notice-stream.ts`, sub-phase 4.3a, same
 * licensor; its owner decisions 424, 425, 431 and 432).
 *
 * The only `new EventSource` of the PM module
 * (`tests/guards/pm-change-notice-client-seam.test.ts`). `LiveUpdatesProvider`
 * loads it on demand, so no page's first load carries it. One stream per tab
 * per workspace, of `GET /pm/change-notices`:
 *
 * - **Events.** `ready` (the stream is open and filtered), `notice` (one
 *   change notice, parsed with the shared strict schema; an unknown kind or a
 *   malformed one is dropped and counted, so an older tab survives a newer
 *   server), `resync-all` (the server's subscriber came back: notices may have
 *   been lost), `end` (the server ended the stream, with a reason).
 * - **A renewal is no outage.** This server ends every stream after 15 minutes
 *   (`renew`, where Islestone keeps one for a day), so the client connects
 *   again at once instead of waiting for `retry:`; what is published in that
 *   round trip is caught by the next read.
 * - **Catch-up** (decision 431). No catch-up endpoint: a reconnect after more
 *   than 5 seconds down, an `end` for `resync`, and a tab shown again after its
 *   stream was closed each ask the provider to revalidate once (`onResync`).
 *   An `end` for `access` asks at once (a removed member's reconnect is
 *   refused and would never answer `ready`) and again when the stream is back.
 * - **Hidden tabs** (decision 425). A tab hidden for 5 minutes closes its
 *   stream (`idle`, never "down": no chip); shown again, it reopens and
 *   revalidates.
 * - **Refused or failed connections.** A connection the browser gave up on (a
 *   non-200, a proxy refusing the type) is retried here with exponential
 *   backoff, 1 to 60 seconds, jittered; the server's own `retry:` (1 to 5
 *   seconds, jittered) spreads ordinary reconnects after a release.
 * - **Refused for good** (#6909). An `EventSource` does not say why the browser
 *   gave up, so for a stream that was open once the client then asks the same
 *   address for the answer's status alone. No right (403) or nothing there for
 *   them (404): the person may no longer read the page, and the `end` for
 *   `access` that says so may never have arrived. The client asks the provider
 *   once to refresh the page, and closes. A session that ended (401) closes it
 *   too, but leaves the page: the app's own notice offers the sign-in, and what
 *   the person was typing stays (#2222). A limit, a restarting server and a
 *   lost network answer otherwise, or not at all, and are only retried.
 *
 * Nothing else here fetches, and nothing polls: the provider hands notices to
 * their listeners, and reads stay in the data hooks.
 */
import { pmStatusOf } from '@/lib/pm/data/api-client';
import { parseChangeNotice, type ChangeNotice } from '@/lib/pm/live/notice-schema';

/** `connecting` before the first `ready`; `idle` while a hidden tab's stream is closed. */
export type StreamStatus = 'connecting' | 'live' | 'down' | 'idle';

/** Why the provider should revalidate what is mounted. */
export type ResyncReason = 'reconnect' | 'server' | 'shown' | 'access';

/** A hidden tab's stream closes after this long (decision 425). */
export const HIDDEN_CLOSE_MS = 5 * 60_000;
/** A reconnect after more than this long down revalidates (decision 431). */
export const RECONNECT_GAP_MS = 5_000;
/** The backoff for a connection the browser gave up on. */
export const RETRY_MIN_MS = 1_000;
export const RETRY_MAX_MS = 60_000;

/** What the client needs of `EventSource`: the browser's, or a test's. */
export interface NoticeEventSource {
    readonly readyState: number;
    addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void;
    onerror: ((event: Event) => void) | null;
    close(): void;
}

type EventSourceCtor = new (url: string, init?: { withCredentials?: boolean }) => NoticeEventSource;

/** The `document` the client watches for visibility. */
export interface VisibilitySource {
    readonly hidden: boolean;
    addEventListener(type: 'visibilitychange', listener: () => void): void;
    removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

export interface ChangeNoticeStreamOptions {
    url: string;
    onNotice(notice: ChangeNotice): void;
    onStatus(status: StreamStatus): void;
    onResync(reason: ResyncReason): void;
    /** The status `url` answers with, or `null` for no answer: the module's own request, or a test's. */
    statusOf?: (url: string, signal: AbortSignal) => Promise<number | null>;
    EventSourceImpl?: EventSourceCtor;
    visibility?: VisibilitySource;
    now?: () => number;
    random?: () => number;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (handle: unknown) => void;
}

export interface ChangeNoticeStreamHandle {
    close(): void;
    /** Events dropped as unknown or malformed since the stream opened. */
    dropped(): number;
}

const CLOSED = 2;

/** The answers that asking again does not change: signed out, no right, nothing there for this person. */
const REFUSALS: ReadonlySet<number | null> = new Set([401, 403, 404]);

function endReason(data: string): string | null {
    try {
        const parsed = JSON.parse(data) as { reason?: unknown };
        return typeof parsed.reason === 'string' ? parsed.reason : null;
    } catch {
        return null;
    }
}

/** Open the tab's stream; `close()` ends it and every timer. */
export function openChangeNoticeStream(opts: ChangeNoticeStreamOptions): ChangeNoticeStreamHandle {
    const Impl = opts.EventSourceImpl;
    const available = Boolean(Impl) || typeof EventSource !== 'undefined';
    const doc = opts.visibility ?? (typeof document !== 'undefined' ? document : undefined);
    const now = opts.now ?? Date.now;
    const random = opts.random ?? Math.random;
    const setTimer = opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
    const statusOf = opts.statusOf ?? pmStatusOf;
    const clearTimer = opts.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));

    let es: NoticeEventSource | null = null;
    let closed = false;
    let idle = false;
    let everLive = false;
    let downAt: number | null = null;
    let pendingResync: ResyncReason | null = null;
    let attempt = 0;
    let retryTimer: unknown = null;
    let question: AbortController | null = null;
    let hiddenTimer: unknown = null;
    let dropped = 0;
    let status: StreamStatus | null = null;

    const setStatus = (next: StreamStatus) => {
        if (next === status) return;
        status = next;
        opts.onStatus(next);
    };

    const markDown = () => {
        if (closed || idle) return;
        if (downAt === null) downAt = now();
        setStatus('down');
    };

    const stopSource = () => {
        if (es) {
            es.onerror = null;
            es.close();
            es = null;
        }
    };

    const scheduleRetry = () => {
        stopSource();
        if (retryTimer !== null) return;
        const base = Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** attempt);
        attempt += 1;
        const delay = Math.round(base / 2 + random() * (base / 2));
        retryTimer = setTimer(() => {
            retryTimer = null;
            connect();
        }, delay);
    };

    const dropQuestion = () => {
        question?.abort();
        question = null;
    };

    /** Why did the browser give up? Beside the retry, which goes on unless the answer is a refusal. */
    const askWhetherRefused = async () => {
        dropQuestion();
        const asked = new AbortController();
        question = asked;
        const answer = await statusOf(opts.url, asked.signal);
        // Closed, hidden, open again or asked anew meanwhile: this answer is of the past.
        if (question !== asked) return;
        // Known by its status; a stream that did open is let go.
        dropQuestion();
        if (!REFUSALS.has(answer)) return;
        close();
        if (answer !== 401) opts.onResync('access');
    };

    function connect() {
        if (closed || idle || !available) return;
        if (!everLive && downAt === null) setStatus('connecting');
        let source: NoticeEventSource;
        try {
            source = Impl
                ? new Impl(opts.url, { withCredentials: true })
                : (new EventSource(opts.url, { withCredentials: true }) as unknown as NoticeEventSource);
        } catch {
            markDown();
            scheduleRetry();
            return;
        }
        es = source;
        source.addEventListener('ready', () => {
            if (es !== source) return;
            dropQuestion();
            attempt = 0;
            const gap = downAt === null ? 0 : now() - downAt;
            const reason = pendingResync ?? (everLive && gap > RECONNECT_GAP_MS ? 'reconnect' : null);
            pendingResync = null;
            everLive = true;
            downAt = null;
            setStatus('live');
            if (reason) opts.onResync(reason);
        });
        source.addEventListener('notice', (event) => {
            if (es !== source) return;
            const notice = parseChangeNotice(String(event.data));
            if (notice) opts.onNotice(notice);
            else dropped += 1;
        });
        source.addEventListener('resync-all', () => {
            if (es !== source) return;
            opts.onResync('server');
        });
        source.addEventListener('end', (event) => {
            if (es !== source) return;
            const reason = endReason(String(event.data));
            // Access changed: what is mounted is revalidated at once, so
            // a removed member's page reaches its refusal while the reconnect
            // is refused, and once more when the stream is back (notices sent
            // meanwhile were missed). The server could not keep the stream
            // whole: revalidated once it is back.
            if (reason === 'access') {
                pendingResync = 'reconnect';
                markDown();
                opts.onResync('access');
                return;
            }
            if (reason === 'renew') {
                stopSource();
                connect();
                return;
            }
            if (reason === 'resync') pendingResync = 'reconnect';
            markDown();
        });
        source.onerror = () => {
            if (es !== source) return;
            markDown();
            // The browser reconnects by itself unless it gave up on the
            // connection (a non-200 or the wrong type): then we do.
            if (source.readyState !== CLOSED) return;
            scheduleRetry();
            if (everLive) void askWhetherRefused();
        };
    }

    const closeForHidden = () => {
        hiddenTimer = null;
        if (closed) return;
        idle = true;
        stopSource();
        dropQuestion();
        if (retryTimer !== null) {
            clearTimer(retryTimer);
            retryTimer = null;
        }
        downAt = null;
        attempt = 0;
        setStatus('idle');
    };

    const onVisibility = () => {
        if (closed || !doc) return;
        if (doc.hidden) {
            if (hiddenTimer === null && !idle) hiddenTimer = setTimer(closeForHidden, HIDDEN_CLOSE_MS);
            return;
        }
        if (hiddenTimer !== null) {
            clearTimer(hiddenTimer);
            hiddenTimer = null;
        }
        if (idle) {
            idle = false;
            pendingResync = 'shown';
            connect();
        }
    };

    function close() {
        if (closed) return;
        closed = true;
        stopSource();
        dropQuestion();
        if (retryTimer !== null) clearTimer(retryTimer);
        if (hiddenTimer !== null) clearTimer(hiddenTimer);
        retryTimer = null;
        hiddenTimer = null;
        doc?.removeEventListener('visibilitychange', onVisibility);
    }

    doc?.addEventListener('visibilitychange', onVisibility);
    if (doc?.hidden) onVisibility();
    connect();

    return { close, dropped: () => dropped };
}
