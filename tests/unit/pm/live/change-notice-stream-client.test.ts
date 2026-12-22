/**
 * The tab's change-notice stream client (Islestone module A28a;
 * Islestone's test of the same name, same licensor; its owner decisions 425, 431
 * and 432), driven with a fake `EventSource`, fake timers and a fake
 * document: what each server event does, when it asks for a revalidation,
 * the hidden-tab close, and the backoff after a refused connection.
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

function start(overrides: Partial<ChangeNoticeStreamOptions> = {}) {
    const notices: ChangeNotice[] = [];
    const statuses: StreamStatus[] = [];
    const resyncs: ResyncReason[] = [];
    const doc = new FakeDoc();
    const handle = openChangeNoticeStream({
        url: '/api/t/acme/pm/change-notices',
        onNotice: (n) => notices.push(n),
        onStatus: (s) => statuses.push(s),
        onResync: (r) => resyncs.push(r),
        EventSourceImpl: FakeSource,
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
    return { notices, statuses, resyncs, doc, handle, source: () => FakeSource.all[FakeSource.all.length - 1]! };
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
