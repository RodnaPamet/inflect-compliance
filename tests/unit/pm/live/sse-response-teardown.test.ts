/**
 * inflect #5624 — the SSE writer's teardown, driven rather than scanned
 * (copied with the writer in 1.6; adapted in 4.3a to `sseResponse`, whose
 * caller supplies its own teardown in place of the retired notification bus).
 *
 * One flag used to carry two meanings: a failed enqueue set `closed`, and
 * `cleanup` read `closed` as "already torn down" and returned before
 * `clearInterval` or the subscription's release. So the 25 s heartbeat ran for
 * the life of the process and the subscriber stayed registered.
 *
 * These drive the real function with a real `ReadableStream`, through a
 * subclass that captures the controller so `enqueue` can be made to throw the
 * way a cancelled controller does. The assertions are the two things that
 * leaked: the caller's registrations (`live`) and `jest.getTimerCount()`.
  *
 * Copied from Islestone (`tests/unit/live/sse-response-teardown.test.ts`) for the PM
 * module's copy (module map, F2d), same licensor.
 */
import { sseResponse, type SseChannel } from '@/lib/pm/live/sse-response';

const RealReadableStream = globalThis.ReadableStream;

interface Captured {
    enqueueCalls: number;
    failEnqueue: boolean;
    cancel?: () => void;
}
let cap: Captured;

/**
 * A real stream (so `new Response(stream)` still works) whose controller is
 * wrapped, so a test can make `enqueue` throw at a chosen moment without
 * cancelling the stream — which would call `cancel()` and conflate the two
 * teardown paths this test keeps apart.
 */
class CapturingReadableStream<T> extends RealReadableStream<T> {
    constructor(source: UnderlyingDefaultSource<T>, strategy?: QueuingStrategy<T>) {
        const wrapped: UnderlyingDefaultSource<T> = {
            ...source,
            start(controller) {
                return source.start?.({
                    ...controller,
                    enqueue(chunk: T) {
                        cap.enqueueCalls += 1;
                        if (cap.failEnqueue) throw new TypeError('stream is closed');
                        controller.enqueue(chunk);
                    },
                    close: () => controller.close(),
                } as ReadableStreamDefaultController<T>);
            },
        };
        super(wrapped, strategy);
        cap.cancel = source.cancel ? () => void source.cancel?.(undefined) : undefined;
    }
}

/** The registrations the caller's `open` made and its teardown has not released. */
let live = 0;
let channels: SseChannel[] = [];
const getSubscriberCount = () => live;

const open = (signal: AbortSignal) =>
    sseResponse({
        signal,
        retryMs: 1_000,
        open(channel) {
            live += 1;
            channels.push(channel);
            return () => {
                live -= 1;
            };
        },
    });

beforeEach(() => {
    jest.useFakeTimers();
    live = 0;
    channels = [];
    cap = { enqueueCalls: 0, failEnqueue: false };
    // Substituted per test rather than at import: the module reads the global
    // at CALL time, inside sseResponse.
    (globalThis as { ReadableStream: unknown }).ReadableStream = CapturingReadableStream;
});

afterEach(() => {
    (globalThis as { ReadableStream: unknown }).ReadableStream = RealReadableStream;
    jest.useRealTimers();
});

describe('#5624 — a failed enqueue must not disable the teardown', () => {
    it('writes the retry delay and the first comment before anything else', async () => {
        jest.useRealTimers();
        const ac = new AbortController();
        const res = open(ac.signal);
        const reader = res.body!.getReader();
        const first = new TextDecoder().decode((await reader.read()).value);
        expect(first).toBe('retry: 1000\n: connected\n\n');
        expect(res.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
        expect(res.headers.get('cache-control')).toBe('no-cache, no-transform');
        ac.abort();
    });

    it('close sends its last event, then releases once', () => {
        const ac = new AbortController();
        open(ac.signal);
        const before = cap.enqueueCalls;
        channels[0]!.close({ event: 'end', data: '{"reason":"access"}' });
        expect(cap.enqueueCalls).toBe(before + 1);
        expect(getSubscriberCount()).toBe(0);
        expect(channels[0]!.closed).toBe(true);
        channels[0]!.close({ event: 'end', data: '{}' });
        expect(cap.enqueueCalls).toBe(before + 1);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('subscribes and arms exactly one heartbeat on connect', () => {
        const ac = new AbortController();
        open(ac.signal);
        expect(getSubscriberCount()).toBe(1);
        expect(jest.getTimerCount()).toBe(1);
    });

    it('CONTROL — a plain abort unsubscribes and clears the heartbeat', () => {
        // The path that always worked. Without this the test below could pass
        // against a cleanup that never runs at all.
        const ac = new AbortController();
        open(ac.signal);
        ac.abort();
        expect(getSubscriberCount()).toBe(0);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('THE BUG — a heartbeat that fails to enqueue, then an abort, still tears down', () => {
        const ac = new AbortController();
        open(ac.signal);

        // The client is gone; the next write throws the way a dead controller
        // does. This is the moment that used to set the flag cleanup misreads.
        cap.failEnqueue = true;
        jest.advanceTimersByTime(25_000);

        ac.abort();

        // Before #5624 both of these were 1: the interval ran for the life of
        // the process and the subscriber stayed in the bus's Set.
        expect(getSubscriberCount()).toBe(0);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('a failed enqueue tears down on its own, without waiting for an abort', () => {
        // Stronger than the issue asked for, and the reason it is safe: the
        // failed write is the one event that reliably observes the disconnect.
        const ac = new AbortController();
        open(ac.signal);
        cap.failEnqueue = true;
        jest.advanceTimersByTime(25_000);

        expect(getSubscriberCount()).toBe(0);
        expect(jest.getTimerCount()).toBe(0);
        void ac;
    });

    it('a failed SEND also tears down, not just a failed heartbeat', () => {
        // The other writer into safeEnqueue: a notice written to a stream
        // whose client has gone.
        const ac = new AbortController();
        open(ac.signal);
        cap.failEnqueue = true;

        channels[0]!.send('notice', '{"kind":"notification","userId":"u1"}');

        expect(getSubscriberCount()).toBe(0);
        expect(jest.getTimerCount()).toBe(0);
        void ac;
    });

    it('the heartbeat stops FIRING, not merely stops writing', () => {
        // `closed` alone would make safeEnqueue a no-op while the interval kept
        // waking the process every 25s. Count the callback, not the bytes.
        const ac = new AbortController();
        open(ac.signal);
        ac.abort();
        const before = cap.enqueueCalls;
        jest.advanceTimersByTime(25_000 * 20);
        expect(cap.enqueueCalls).toBe(before);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('an ALREADY-aborted signal does not leave a subscription behind', () => {
        // addEventListener on an aborted signal never fires, so this needed its
        // own check rather than a listener.
        const ac = new AbortController();
        ac.abort();
        open(ac.signal);
        expect(getSubscriberCount()).toBe(0);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('cancelling the stream tears down without the signal aborting', () => {
        const ac = new AbortController();
        open(ac.signal);
        expect(getSubscriberCount()).toBe(1);

        cap.cancel?.();

        expect(getSubscriberCount()).toBe(0);
        expect(jest.getTimerCount()).toBe(0);
        void ac;
    });

    it('teardown is idempotent — every path can run after every other', () => {
        const ac = new AbortController();
        open(ac.signal);
        cap.failEnqueue = true;
        jest.advanceTimersByTime(25_000);
        ac.abort();
        cap.cancel?.();
        ac.abort();
        expect(getSubscriberCount()).toBe(0);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('two streams for the same user are torn down independently', () => {
        const a = new AbortController();
        const b = new AbortController();
        open(a.signal);
        open(b.signal);
        expect(getSubscriberCount()).toBe(2);
        expect(jest.getTimerCount()).toBe(2);

        a.abort();

        expect(getSubscriberCount()).toBe(1);
        expect(jest.getTimerCount()).toBe(1);
        b.abort();
        expect(getSubscriberCount()).toBe(0);
    });
});
