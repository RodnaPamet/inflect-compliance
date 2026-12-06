/**
 * The A2A stream loop and its bounds (#6123): an event when the status moves,
 * the end on a terminal status, nothing sent once the caller is no longer
 * admitted, a keep-alive, a maximum duration, a per-principal cap, and the
 * shutdown sweep.
 */
import {
    A2A_STREAM_KEEPALIVE_MS,
    A2A_STREAM_MAX_MS,
    A2A_STREAM_POLL_MS,
    MAX_OPEN_A2A_STREAMS_PER_PRINCIPAL,
    _resetOpenA2aStreamsForTesting,
    a2aStreamResponseBody,
    closeOpenA2aStreams,
    openA2aStreamCount,
    reserveA2aStream,
    runA2aStream,
    sseEvent,
    type A2aStreamSource,
} from '@/lib/agentic/a2a/stream';

afterEach(() => _resetOpenA2aStreamsForTesting());

/** A clock that advances only when the loop sleeps. */
function fakeClock() {
    let t = 0;
    return {
        now: () => t,
        sleep: async (ms: number) => {
            t += ms;
        },
    };
}

/** A source whose status follows `statuses`, one per read, the last repeating. */
function source(statuses: Array<string | null>, admitted: () => boolean = () => true) {
    let i = 0;
    const emitted: string[] = [];
    const src: A2aStreamSource = {
        readStatus: async () => statuses[Math.min(i++, statuses.length - 1)],
        isTerminal: (s) => s === 'COMPLETED' || s === 'FAILED',
        stillAdmitted: async () => admitted(),
        emit: async (status) => {
            emitted.push(status);
            return { data: JSON.stringify({ status }), id: `r-${status}` };
        },
    };
    return { src, emitted };
}

function sink() {
    const chunks: string[] = [];
    const ac = new AbortController();
    return { chunks, ac, sink: { send: (c: string) => chunks.push(c), signal: ac.signal } };
}

describe('runA2aStream', () => {
    it('sends the status now, again each time it moves, and ends on a terminal one', async () => {
        const { src, emitted } = source(['RUNNING', 'RUNNING', 'AWAITING_APPROVAL', 'RUNNING', 'COMPLETED']);
        const s = sink();
        expect(await runA2aStream(src, s.sink, fakeClock())).toBe('TERMINAL');
        expect(emitted).toEqual(['RUNNING', 'AWAITING_APPROVAL', 'RUNNING', 'COMPLETED']);
        expect(s.chunks.filter((c) => c.startsWith('id:'))).toHaveLength(4);
    });

    it('sends nothing more once the caller is no longer admitted', async () => {
        let ok = true;
        const { src, emitted } = source(['RUNNING', 'RUNNING', 'COMPLETED'], () => ok);
        const s = sink();
        const clock = fakeClock();
        const sleep = clock.sleep;
        clock.sleep = async (ms: number) => {
            ok = false;
            await sleep(ms);
        };
        expect(await runA2aStream(src, s.sink, clock)).toBe('NOT_ADMITTED');
        expect(emitted).toEqual(['RUNNING']);
    });

    it('ends when the run is gone', async () => {
        const { src } = source([null]);
        expect(await runA2aStream(src, sink().sink, fakeClock())).toBe('RUN_GONE');
    });

    it('keeps the connection alive, and ends after its maximum duration', async () => {
        const { src, emitted } = source(['RUNNING']);
        const s = sink();
        expect(await runA2aStream(src, s.sink, fakeClock())).toBe('MAX_DURATION');
        expect(emitted).toEqual(['RUNNING']);
        const keepAlives = s.chunks.filter((c) => c === ':\n\n').length;
        // A keep-alive is due at the first poll at least KEEPALIVE after the last write.
        const due = Math.ceil(A2A_STREAM_KEEPALIVE_MS / A2A_STREAM_POLL_MS) * A2A_STREAM_POLL_MS;
        expect(keepAlives).toBe(Math.floor(A2A_STREAM_MAX_MS / due));
        expect(A2A_STREAM_POLL_MS).toBeLessThan(A2A_STREAM_KEEPALIVE_MS);
    });

    it('stops when the caller goes', async () => {
        const { src } = source(['RUNNING']);
        const s = sink();
        const clock = fakeClock();
        clock.sleep = async () => s.ac.abort();
        expect(await runA2aStream(src, s.sink, clock)).toBe('ABORTED');
    });
});

describe('sseEvent', () => {
    it('frames an event with its receipt as the id, and without one when there is none', () => {
        expect(sseEvent({ data: '{"a":1}', id: 'abc' })).toBe('id: abc\ndata: {"a":1}\n\n');
        expect(sseEvent({ data: '{"a":1}' })).toBe('data: {"a":1}\n\n');
    });

    it('refuses a field that would break the framing', () => {
        expect(() => sseEvent({ data: 'a\nb' })).toThrow();
        expect(() => sseEvent({ data: 'a', id: 'x\ny' })).toThrow();
    });
});

describe('open streams', () => {
    it('caps each principal, independently, and a release frees the slot', () => {
        const held = Array.from({ length: MAX_OPEN_A2A_STREAMS_PER_PRINCIPAL }, () => reserveA2aStream('peer:p1'));
        expect(held.every(Boolean)).toBe(true);
        expect(reserveA2aStream('peer:p1')).toBeNull();
        expect(reserveA2aStream('peer:p2')).not.toBeNull();
        held[0]!.release();
        expect(reserveA2aStream('peer:p1')).not.toBeNull();
    });

    it('the shutdown sweep closes every stream and releases its slot', async () => {
        const slot = reserveA2aStream('host:h1')!;
        const { src } = source(['RUNNING']);
        const body = a2aStreamResponseBody({ slot, source: src });
        const reader = body.getReader();
        const first = await reader.read();
        expect(new TextDecoder().decode(first.value)).toContain('data: ');
        expect(openA2aStreamCount()).toBe(1);
        expect(closeOpenA2aStreams()).toEqual({ closed: 1, failed: 0 });
        expect(openA2aStreamCount()).toBe(0);
        expect((await reader.read()).done).toBe(true);
    });

    it('a stream that ends releases its slot', async () => {
        const slot = reserveA2aStream('host:h2')!;
        const { src } = source(['COMPLETED']);
        const text = await new Response(a2aStreamResponseBody({ slot, source: src })).text();
        expect(text).toBe('id: r-COMPLETED\ndata: {"status":"COMPLETED"}\n\n');
        expect(openA2aStreamCount()).toBe(0);
    });
});
