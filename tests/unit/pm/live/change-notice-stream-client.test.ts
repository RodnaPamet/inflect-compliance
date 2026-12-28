/**
 * The tab's change-notice stream client (Islestone module A28a;
 * Islestone's test of the same name, same licensor; its owner decisions 425, 431
 * and 432), driven with a fake `EventSource`, fake timers and a fake
 * document: what each server event does, when it asks for a revalidation,
 * the hidden-tab close, the backoff after a connection the browser gave up on,
 * and what a refusal ends (#6909).
 */
import {
    HIDDEN_CLOSE_MS,
    RECONNECT_GAP_MS,
    openChangeNoticeStream,
    type ChangeNoticeStreamOptions,
    type NoticeEventSource,
    type ResyncReason,
    type StreamStatus,
    type VisibilitySource,
} from '@/components/pm/live/change-notice-stream';
import { __resetSessionExpiryForTests, isSessionExpired } from '@/lib/auth/session-expiry';
import { pmStatusOf } from '@/lib/pm/data/api-client';
import type { ChangeNotice } from '@/lib/pm/live/notice-schema';

class FakeSource implements NoticeEventSource {
    static all: FakeSource[] = [];
    readyState = 0;
    onerror: ((event: Event) => void) | null = null;
    closed = false;
    readonly listeners = new Map<string, Array<(e: MessageEvent<string>) => void>>();
    constructor(readonly url: string, readonly init?: { withCredentials?: boolean }) {
        FakeSource.all.push(this);
    }
    addEventListener(type: string, listener: (e: MessageEvent<string>) => void) {
        this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }
    close() {
        this.closed = true;
        this.readyState = 2;
    }
    emit(type: string, data = '{}') {
        for (const l of this.listeners.get(type) ?? []) l({ data } as MessageEvent<string>);
    }
    fail(gaveUp = false) {
        this.readyState = gaveUp ? 2 : 0;
        this.onerror?.(new Event('error'));
    }
}

class FakeDoc implements VisibilitySource {
    hidden = false;
    private listener: (() => void) | null = null;
    addEventListener(_t: 'visibilitychange', l: () => void) { this.listener = l; }
    removeEventListener() { this.listener = null; }
    set(hidden: boolean) { this.hidden = hidden; this.listener?.(); }
}

let clock = 0;
let timers: Array<{ at: number; fn: () => void; id: number }> = [];
let nextTimer = 0;
const advance = (ms: number) => {
    clock += ms;
    for (;;) {
        const due = timers.filter((t) => t.at <= clock).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers = timers.filter((t) => t !== due);
        due.fn();
    }
};

/** Every answer given so far has been acted on. */
const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

function start(overrides: Partial<ChangeNoticeStreamOptions> = {}) {
    const notices: ChangeNotice[] = [];
    const statuses: StreamStatus[] = [];
    const resyncs: ResyncReason[] = [];
    const doc = new FakeDoc();
    const asked: Array<{ url: string; signal: AbortSignal; answer: (status: number | null) => Promise<void> }> = [];
    const handle = openChangeNoticeStream({
        url: '/api/t/acme/pm/change-notices',
        onNotice: (n) => notices.push(n),
        onStatus: (s) => statuses.push(s),
        onResync: (r) => resyncs.push(r),
        EventSourceImpl: FakeSource,
        statusOf: (url, signal) =>
            new Promise((resolve) => {
                asked.push({ url, signal, answer: (status) => (resolve(status), settled()) });
            }),
        visibility: doc,
        now: () => clock,
        random: () => 0.5,
        setTimer: (fn, ms) => {
            const id = (nextTimer += 1);
            timers.push({ at: clock + ms, fn, id });
            return id;
        },
        clearTimer: (h) => {
            timers = timers.filter((t) => t.id !== h);
        },
        ...overrides,
    });
    return { notices, statuses, resyncs, doc, asked, handle, source: () => FakeSource.all[FakeSource.all.length - 1]! };
}

beforeEach(() => {
    FakeSource.all = [];
    clock = 0;
    timers = [];
});

describe('the stream client', () => {
    it('opens one stream with credentials, and is live on `ready`', () => {
        const s = start();
        expect(FakeSource.all).toHaveLength(1);
        expect(s.source().url).toBe('/api/t/acme/pm/change-notices');
        expect(s.source().init).toEqual({ withCredentials: true });
        expect(s.statuses).toEqual(['connecting']);
        s.source().emit('ready');
        expect(s.statuses).toEqual(['connecting', 'live']);
        expect(s.resyncs).toEqual([]);
    });

    it('hands on notices the shared schema accepts, and drops and counts the rest', () => {
        const s = start();
        s.source().emit('ready');
        s.source().emit('notice', JSON.stringify({ kind: 'notification', userId: 'u1' }));
        s.source().emit('notice', JSON.stringify({ kind: 'notification', userId: 'u1', title: 'leaked' }));
        s.source().emit('notice', JSON.stringify({ kind: 'fromTheFuture', id: 'x' }));
        s.source().emit('notice', 'not json');
        expect(s.notices).toEqual([{ kind: 'notification', userId: 'u1' }]);
        expect(s.handle.dropped()).toBe(3);
    });

    it('a reconnect after more than 5 seconds down asks for one revalidation; a quick one does not', () => {
        const s = start();
        s.source().emit('ready');
        s.source().fail();
        advance(RECONNECT_GAP_MS - 1);
        s.source().emit('ready');
        expect(s.resyncs).toEqual([]);

        s.source().fail();
        advance(RECONNECT_GAP_MS + 1);
        s.source().emit('ready');
        expect(s.resyncs).toEqual(['reconnect']);
        expect(s.statuses).toEqual(['connecting', 'live', 'down', 'live', 'down', 'live']);
    });

    it("the server's `resync-all` asks for a revalidation at once", () => {
        const s = start();
        s.source().emit('ready');
        s.source().emit('resync-all');
        expect(s.resyncs).toEqual(['server']);
    });

    it('an `end` for access revalidates at once, and again once the stream is back, however quickly', () => {
        const s = start();
        s.source().emit('ready');
        s.source().emit('end', JSON.stringify({ reason: 'access' }));
        expect(s.statuses[s.statuses.length - 1]).toBe('down');
        // At once: a removed member's reconnect is refused and never answers `ready`.
        expect(s.resyncs).toEqual(['access']);
        s.source().emit('ready');
        expect(s.resyncs).toEqual(['access', 'reconnect']);
    });

    it('an `end` for restart is an ordinary reconnect: nothing to revalidate when it is quick', () => {
        const s = start();
        s.source().emit('ready');
        s.source().emit('end', JSON.stringify({ reason: 'restart' }));
        advance(2_000);
        s.source().emit('ready');
        expect(s.resyncs).toEqual([]);
    });

    it('an `end` for renew connects again at once: never down, nothing to revalidate', () => {
        const s = start();
        s.source().emit('ready');
        const first = s.source();
        first.emit('end', JSON.stringify({ reason: 'renew' }));
        expect(first.closed).toBe(true);
        expect(s.source()).not.toBe(first);
        s.source().emit('ready');
        expect(s.statuses).toEqual(['connecting', 'live']);
        expect(s.resyncs).toEqual([]);
    });

    it('retries a connection the browser gave up on, with growing jittered backoff', () => {
        const s = start();
        s.source().fail(true);
        expect(FakeSource.all).toHaveLength(1);
        expect(FakeSource.all[0]!.closed).toBe(true);
        advance(749);
        expect(FakeSource.all).toHaveLength(1);
        advance(1);
        expect(FakeSource.all).toHaveLength(2);
        s.source().fail(true);
        advance(1_499);
        expect(FakeSource.all).toHaveLength(2);
        advance(1);
        expect(FakeSource.all).toHaveLength(3);
        s.source().emit('ready');
        expect(s.statuses).toEqual(['connecting', 'down', 'live']);
    });

    describe('a reconnect the browser gave up on (#6909)', () => {
        /** Live, then cut off before any `end` arrived, and the reconnect not taken. */
        const cutOff = () => {
            const s = start();
            s.source().emit('ready');
            s.source().fail();
            s.source().fail(true);
            return s;
        };

        it.each([403, 404])('refused with %i: the page is refreshed once and nothing is asked again', async (status) => {
            const s = cutOff();
            expect(s.asked.map((a) => a.url)).toEqual(['/api/t/acme/pm/change-notices']);
            expect(s.resyncs).toEqual([]);
            await s.asked[0]!.answer(status);
            expect(s.resyncs).toEqual(['access']);
            expect(s.statuses.at(-1)).toBe('down');
            // Neither time nor a tab hidden and shown again brings another request or another refresh.
            advance(HIDDEN_CLOSE_MS);
            s.doc.set(true);
            advance(HIDDEN_CLOSE_MS * 2);
            s.doc.set(false);
            advance(HIDDEN_CLOSE_MS);
            expect([FakeSource.all.length, s.asked.length, s.resyncs, timers]).toEqual([1, 1, ['access'], []]);
        });

        it('refused after an `end` for access that did arrive: a page still open then is refreshed once more, and that is the last', async () => {
            const s = start();
            s.source().emit('ready');
            s.source().emit('end', JSON.stringify({ reason: 'access' }));
            s.source().fail(true);
            await s.asked[0]!.answer(403);
            advance(HIDDEN_CLOSE_MS);
            expect([FakeSource.all.length, s.asked.length, s.resyncs]).toEqual([1, 1, ['access', 'access']]);
        });

        it('refused because the session ended: nothing is asked again, and the page is left to the notice', async () => {
            const s = cutOff();
            await s.asked[0]!.answer(401);
            advance(HIDDEN_CLOSE_MS);
            expect([FakeSource.all.length, s.asked.length, s.resyncs, timers]).toEqual([1, 1, [], []]);
        });

        it.each([null, 200, 429, 500, 502, 503])('any other answer (%s) is only retried, and the stream comes back', async (status) => {
            const s = cutOff();
            await s.asked[0]!.answer(status);
            // Whoever asked lets the answer's body go.
            expect(s.asked[0]!.signal.aborted).toBe(true);
            expect(s.resyncs).toEqual([]);
            advance(750);
            expect(FakeSource.all).toHaveLength(2);
            s.source().emit('ready');
            expect([s.statuses.at(-1), s.resyncs]).toEqual(['live', []]);
        });

        it('an outage that ends in a refusal is still heard: each time the browser gives up asks anew', async () => {
            const s = cutOff();
            await s.asked[0]!.answer(503);
            advance(750);
            s.source().fail(true);
            await s.asked[1]!.answer(403);
            expect(s.resyncs).toEqual(['access']);
            advance(HIDDEN_CLOSE_MS);
            expect(FakeSource.all).toHaveLength(2);
        });

        it('an answer that comes after the stream is back, hidden or closed says nothing', async () => {
            const back = cutOff();
            advance(750);
            back.source().emit('ready');
            const hidden = cutOff();
            hidden.doc.set(true);
            advance(HIDDEN_CLOSE_MS);
            const closed = cutOff();
            closed.handle.close();
            for (const s of [back, hidden, closed]) {
                expect(s.asked[0]!.signal.aborted).toBe(true);
                await s.asked[0]!.answer(403);
                expect(s.resyncs).toEqual([]);
            }
            expect(back.statuses.at(-1)).toBe('live');
        });

        it('the first connection of a page the server has just made asks nothing, so no page is loaded over and over', () => {
            const s = start();
            s.source().fail(true);
            expect(s.asked).toEqual([]);
            advance(750);
            expect(FakeSource.all).toHaveLength(2);
        });

        it('a network fault the browser retries by itself asks nothing', () => {
            const s = start();
            s.source().emit('ready');
            s.source().fail();
            expect([s.asked.length, FakeSource.all.length, timers]).toEqual([0, 1, []]);
        });
    });

    it('a tab hidden for 5 minutes closes its stream (idle, never down), and shown again reopens and revalidates', () => {
        const s = start();
        s.source().emit('ready');
        s.doc.set(true);
        advance(HIDDEN_CLOSE_MS - 1);
        expect(s.source().closed).toBe(false);
        advance(1);
        expect(s.source().closed).toBe(true);
        expect(s.statuses[s.statuses.length - 1]).toBe('idle');

        s.doc.set(false);
        expect(FakeSource.all).toHaveLength(2);
        s.source().emit('ready');
        expect(s.resyncs).toEqual(['shown']);
    });

    it('a tab shown again within 5 minutes keeps its stream', () => {
        const s = start();
        s.source().emit('ready');
        s.doc.set(true);
        advance(HIDDEN_CLOSE_MS - 1_000);
        s.doc.set(false);
        advance(HIDDEN_CLOSE_MS);
        expect(FakeSource.all).toHaveLength(1);
        expect(s.source().closed).toBe(false);
    });

    it('close() ends the stream and every timer, and events after it are ignored', () => {
        const s = start();
        s.source().fail(true);
        s.handle.close();
        advance(120_000);
        expect(FakeSource.all).toHaveLength(1);
        expect(timers).toEqual([]);
    });

    it('does nothing without an EventSource', () => {
        const g = globalThis as { EventSource?: unknown };
        const saved = g.EventSource;
        g.EventSource = undefined;
        try {
            const s = start({ EventSourceImpl: undefined });
            expect(s.statuses).toEqual([]);
            expect(FakeSource.all).toHaveLength(0);
        } finally {
            g.EventSource = saved;
        }
    });
});

describe('the status the client asks for', () => {
    const before = globalThis.fetch;
    const answering = (answer: () => Promise<unknown>) => (globalThis.fetch = jest.fn(answer) as unknown as typeof fetch);
    afterEach(() => {
        globalThis.fetch = before;
        __resetSessionExpiryForTests();
    });

    it.each([
        [200, false],
        [401, true],
        [403, false],
        [503, false],
    ])('%i is handed on, and the notice of an ended session shows only for a 401: %s', async (status, expired) => {
        const fetched = answering(async () => ({ status }));
        const { signal } = new AbortController();
        expect(await pmStatusOf('/api/t/acme/pm/change-notices', signal)).toBe(status);
        expect(fetched).toHaveBeenCalledWith('/api/t/acme/pm/change-notices', { headers: { Accept: 'text/event-stream' }, cache: 'no-store', signal });
        expect(isSessionExpired()).toBe(expired);
    });

    it('nobody answering is no status', async () => {
        answering(async () => {
            throw new TypeError('Failed to fetch');
        });
        expect(await pmStatusOf('/api/t/acme/pm/change-notices', new AbortController().signal)).toBeNull();
    });
});
