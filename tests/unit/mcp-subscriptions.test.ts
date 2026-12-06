/**
 * `subscriptions/listen` (#6121): what a stream acknowledges, what it tells the
 * client, and how it ends. Driven with a fake clock and a fake outlet, so the
 * ten-minute bound runs in microseconds; the route test opens a real stream.
 */
import {
    KEEPALIVE_INTERVAL_MS,
    listenFilterOf,
    MAX_STREAM_MS,
    MAX_SUBSCRIBED_URIS,
    META_SUBSCRIPTION_ID,
    openListenBaseline,
    POLL_INTERVAL_MS,
    runListenStream,
    type ListenIo,
    type SubscriptionSource,
} from '@/lib/mcp/subscriptions';
import {
    _resetOpenListenStreamsForTesting,
    closeOpenListenStreams,
    MAX_OPEN_LISTEN_STREAMS_PER_KEY,
    trackListenStream,
} from '@/lib/mcp/open-subscriptions';
import { rpcError } from '@/lib/mcp/protocol';

const CATALOGUE = 'inflect://frameworks';
const ISO = 'inflect://frameworks/ISO27001/requirements';

/** A source whose reads return whatever `state` holds when they run. */
function sourceOf(state: { uris: string[]; text: Record<string, string> }): SubscriptionSource & {
    reads: string[];
} {
    const reads: string[] = [];
    return {
        reads,
        listResourceUris: jest.fn(async () => [...state.uris]),
        readResourceText: jest.fn(async (uri: string) => {
            reads.push(uri);
            return state.text[uri] ?? '';
        }),
    };
}

/** A fake outlet: `sleep` advances the clock and runs `onTick` at that instant. */
function fakeIo(onTick: (t: number) => void = () => undefined) {
    let t = 0;
    const sent: Array<Record<string, unknown>> = [];
    let comments = 0;
    const abort = new AbortController();
    const io: ListenIo = {
        send: (m) => sent.push(m as Record<string, unknown>),
        comment: () => comments++,
        sleep: async (ms) => {
            t += ms;
            onTick(t);
        },
        now: () => t,
        signal: abort.signal,
    };
    return { io, sent, abort, comments: () => comments, clock: () => t };
}

describe('listenFilterOf', () => {
    it('keeps the flags and deduplicates the URIs', () => {
        expect(
            listenFilterOf({
                notifications: { resourcesListChanged: true, resourceSubscriptions: [ISO, ISO, CATALOGUE] },
            }),
        ).toStrictEqual({ resourcesListChanged: true, resourceSubscriptions: [ISO, CATALOGUE] });
    });

    it.each([
        ['no params', undefined],
        ['no notifications', {}],
        ['notifications that are an array', { notifications: [] }],
        ['a flag that is not a boolean', { notifications: { toolsListChanged: 'yes' } }],
        ['subscriptions that are not an array', { notifications: { resourceSubscriptions: ISO } }],
        ['an empty URI', { notifications: { resourceSubscriptions: [''] } }],
        ['a URI past the bound', { notifications: { resourceSubscriptions: ['x'.repeat(513)] } }],
        [
            'more URIs than the bound',
            { notifications: { resourceSubscriptions: Array.from({ length: MAX_SUBSCRIBED_URIS + 1 }, (_, i) => `u${i}`) } },
        ],
    ])('refuses %s', (_label, params) => {
        expect(listenFilterOf(params)).toBeNull();
    });
});

describe('openListenBaseline', () => {
    it('acknowledges framework coverage only: no tool or prompt changes, and only URIs the list names', async () => {
        const source = sourceOf({ uris: [CATALOGUE, ISO], text: { [ISO]: 'v1' } });
        const baseline = await openListenBaseline(
            {
                toolsListChanged: true,
                promptsListChanged: true,
                resourcesListChanged: true,
                resourceSubscriptions: [ISO, 'inflect://frameworks/NOPE/requirements'],
            },
            source,
        );
        expect(baseline.acknowledged).toStrictEqual({
            resourcesListChanged: true,
            resourceSubscriptions: [ISO],
        });
        expect(source.reads).toEqual([ISO]);
    });

    it('reads nothing for a filter it honours nothing of', async () => {
        const source = sourceOf({ uris: [CATALOGUE], text: {} });
        const baseline = await openListenBaseline({ toolsListChanged: true }, source);
        expect(baseline.acknowledged).toStrictEqual({});
        expect(source.listResourceUris).not.toHaveBeenCalled();
    });

    it('lets a gate refusal through, before any stream exists', async () => {
        const source = sourceOf({ uris: [], text: {} });
        (source.listResourceUris as jest.Mock).mockRejectedValue(new Error('forbidden'));
        await expect(openListenBaseline({ resourcesListChanged: true }, source)).rejects.toThrow('forbidden');
    });
});

describe('runListenStream', () => {
    it('acknowledges first, then tells the client what changed, each carrying the subscription id', async () => {
        const state = { uris: [CATALOGUE, ISO], text: { [ISO]: 'v1' } as Record<string, string> };
        const source = sourceOf(state);
        const baseline = await openListenBaseline(
            { resourcesListChanged: true, resourceSubscriptions: [ISO] },
            source,
        );
        // Coverage moves before the first poll; a framework is installed before the second.
        const { io, sent } = fakeIo((t) => {
            if (t === POLL_INTERVAL_MS) state.text[ISO] = 'v2';
            if (t === 2 * POLL_INTERVAL_MS) state.uris.push('inflect://frameworks/SOC2/requirements');
        });
        const end = await runListenStream(7, baseline, source, io);

        expect(end).toBe('ended');
        expect(sent[0]).toMatchObject({
            method: 'notifications/subscriptions/acknowledged',
            params: {
                notifications: { resourcesListChanged: true, resourceSubscriptions: [ISO] },
                _meta: { [META_SUBSCRIPTION_ID]: 7 },
            },
        });
        const methods = sent.slice(1, -1).map((m) => [m.method, (m.params as { uri?: string }).uri]);
        expect(methods).toEqual([
            ['notifications/resources/updated', ISO],
            ['notifications/resources/list_changed', undefined],
        ]);
        for (const m of sent.slice(1, -1)) {
            expect((m.params as { _meta: unknown })._meta).toStrictEqual({ [META_SUBSCRIPTION_ID]: 7 });
        }
        // The graceful end: the listen request's own result, naming the subscription.
        expect(sent.at(-1)).toMatchObject({
            id: 7,
            result: { resultType: 'complete', _meta: { [META_SUBSCRIPTION_ID]: 7 } },
        });
    });

    it('sends nothing when nothing changed, and ends itself at the bound with keep-alives between', async () => {
        const source = sourceOf({ uris: [ISO], text: { [ISO]: 'same' } });
        const baseline = await openListenBaseline({ resourceSubscriptions: [ISO] }, source);
        const { io, sent, comments, clock } = fakeIo();
        await runListenStream('s', baseline, source, io);
        expect(sent.map((m) => m.method ?? 'result')).toEqual([
            'notifications/subscriptions/acknowledged',
            'result',
        ]);
        expect(clock()).toBe(MAX_STREAM_MS);
        // One keep-alive per tick that was not a poll.
        expect(comments()).toBe(MAX_STREAM_MS / KEEPALIVE_INTERVAL_MS - MAX_STREAM_MS / POLL_INTERVAL_MS);
    });

    it('ends with the gate\'s error when a poll is refused, and reads nothing after', async () => {
        const state = { uris: [ISO], text: { [ISO]: 'v1' } };
        const source = sourceOf(state);
        const baseline = await openListenBaseline({ resourceSubscriptions: [ISO] }, source);
        (source.readResourceText as jest.Mock).mockRejectedValue(new Error('agent killed'));
        const { io, sent } = fakeIo();
        const end = await runListenStream(9, baseline, source, io, (err) =>
            rpcError(9, -32600, (err as Error).message),
        );
        expect(end).toBe('refused');
        expect(sent.at(-1)).toStrictEqual({ jsonrpc: '2.0', id: 9, error: { code: -32600, message: 'agent killed' } });
        expect(source.readResourceText).toHaveBeenCalledTimes(2);
    });

    it('sends nothing after the client goes', async () => {
        const source = sourceOf({ uris: [ISO], text: { [ISO]: 'v1' } });
        const baseline = await openListenBaseline({ resourceSubscriptions: [ISO] }, source);
        const fake = fakeIo((t) => {
            if (t >= KEEPALIVE_INTERVAL_MS) fake.abort.abort();
        });
        const end = await runListenStream(1, baseline, source, fake.io);
        expect(end).toBe('aborted');
        expect(fake.sent).toHaveLength(1);
    });
});

describe('the per-process registry', () => {
    afterEach(() => _resetOpenListenStreamsForTesting());

    it('caps the streams one key holds, and not another key\'s', () => {
        for (let i = 0; i < MAX_OPEN_LISTEN_STREAMS_PER_KEY; i++) {
            expect(trackListenStream('k1', () => undefined)).toBe(true);
        }
        expect(trackListenStream('k1', () => undefined)).toBe(false);
        expect(trackListenStream('k2', () => undefined)).toBe(true);
    });

    it('closes every stream on shutdown, carrying on past one that throws', () => {
        const a = jest.fn();
        const b = jest.fn(() => {
            throw new Error('detached');
        });
        const c = jest.fn();
        trackListenStream('k', a);
        trackListenStream('k', b);
        trackListenStream('k2', c);
        expect(closeOpenListenStreams()).toStrictEqual({ closed: 2, failed: 1 });
        expect(a).toHaveBeenCalled();
        expect(c).toHaveBeenCalled();
        expect(closeOpenListenStreams()).toStrictEqual({ closed: 0, failed: 0 });
    });
});
