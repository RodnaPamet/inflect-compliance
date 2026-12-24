/**
 * The HTTP+JSON binding's edges: which verb each path admits, how an unknown
 * verb or an empty id is answered, the canonical status name each core status
 * maps to, a 200 that carries no result, and how both stream readers treat
 * keep-alives, non-data events and a result that is not one.
 */
import {
    A2A_REST_SEND_RPC_ID,
    a2aRefusalStatus,
    a2aResultOf,
    a2aStreamResults,
    restAnswer,
    restEventStream,
    restToJsonRpc,
    type A2aRestMethod,
} from '@/lib/agentic/a2a/rest-binding';

const route = (method: A2aRestMethod, path: string, query = '', body = '') =>
    restToJsonRpc({ method, segments: path.split('/'), query: new URLSearchParams(query), body, tenant: 'acme' });

const rpcOf = (r: ReturnType<typeof restToJsonRpc>) => {
    if (!r.ok) throw new Error(`expected a route, got ${r.status}`);
    return JSON.parse(r.body) as { id: string; method: string; params: unknown };
};

const streamOf = (text: string) =>
    new ReadableStream<Uint8Array>({
        start(controller) {
            controller.enqueue(new TextEncoder().encode(text));
            controller.close();
        },
    });

const dataLine = (payload: unknown) => `data: ${JSON.stringify(payload)}\n\n`;

describe('restToJsonRpc', () => {
    it('passes a non-numeric query parameter through as a string', () => {
        expect(rpcOf(route('GET', 'tasks', 'contextId=ctx-1&pageSize=5')).params).toEqual({ contextId: 'ctx-1', pageSize: 5 });
    });

    it('sends an empty POST body as null params under the fixed send id', () => {
        const rpc = rpcOf(route('POST', 'message:send', '', '   '));
        expect(rpc).toEqual({ jsonrpc: '2.0', id: A2A_REST_SEND_RPC_ID, method: 'SendMessage', params: null });
    });

    it('streams under SendStreamingMessage', () => {
        expect(rpcOf(route('POST', 'message:stream', '', '{"message":{}}')).method).toBe('SendStreamingMessage');
    });

    it('refuses a write verb on the two collection reads with 405', () => {
        expect(route('POST', 'extendedAgentCard')).toEqual({ ok: false, status: 405 });
        expect(route('DELETE', 'tasks')).toEqual({ ok: false, status: 405 });
    });

    it('answers 404 for a task path whose id is empty', () => {
        expect(route('POST', 'tasks/:cancel')).toEqual({ ok: false, status: 404 });
    });

    it('admits only GET for a task read and only POST for a cancel', () => {
        expect(route('POST', 'tasks/task-1')).toEqual({ ok: false, status: 405 });
        expect(route('GET', 'tasks/task-1:cancel')).toEqual({ ok: false, status: 405 });
        expect(rpcOf(route('POST', 'tasks/task-1:cancel'))).toMatchObject({ method: 'CancelTask', params: { id: 'task-1' } });
    });

    it('subscribes on GET or POST, refuses DELETE, and answers 404 for an unknown verb', () => {
        expect(rpcOf(route('GET', 'tasks/task-1:subscribe'))).toMatchObject({ method: 'SubscribeToTask', params: { id: 'task-1' } });
        expect(rpcOf(route('POST', 'tasks/task-1:subscribe')).method).toBe('SubscribeToTask');
        expect(route('DELETE', 'tasks/task-1:subscribe')).toEqual({ ok: false, status: 405 });
        expect(route('POST', 'tasks/task-1:pause')).toEqual({ ok: false, status: 404 });
    });

    it('names each push-notification operation and refuses the verbs it has none for', () => {
        expect(rpcOf(route('POST', 'tasks/task-1/pushNotificationConfigs'))).toMatchObject({
            method: 'CreateTaskPushNotificationConfig',
            params: { taskId: 'task-1' },
        });
        expect(rpcOf(route('GET', 'tasks/task-1/pushNotificationConfigs')).method).toBe('ListTaskPushNotificationConfigs');
        expect(route('DELETE', 'tasks/task-1/pushNotificationConfigs')).toEqual({ ok: false, status: 405 });
        expect(rpcOf(route('GET', 'tasks/task-1/pushNotificationConfigs/cfg-1'))).toMatchObject({
            method: 'GetTaskPushNotificationConfig',
            params: { id: 'task-1', pushNotificationConfigId: 'cfg-1' },
        });
        expect(rpcOf(route('DELETE', 'tasks/task-1/pushNotificationConfigs/cfg-1')).method).toBe('DeleteTaskPushNotificationConfig');
        expect(route('POST', 'tasks/task-1/pushNotificationConfigs/cfg-1')).toEqual({ ok: false, status: 405 });
    });
});

describe('a2aRefusalStatus', () => {
    it('maps every status the core answers with to its google.rpc.Code name', () => {
        const names = [400, 401, 403, 404, 405, 409, 413, 429, 503, 500, 502, 418].map((http) => a2aRefusalStatus(http, null).status);
        expect(names).toEqual([
            'INVALID_ARGUMENT',
            'UNAUTHENTICATED',
            'PERMISSION_DENIED',
            'NOT_FOUND',
            'UNIMPLEMENTED',
            'ALREADY_EXISTS',
            'RESOURCE_EXHAUSTED',
            'RESOURCE_EXHAUSTED',
            'UNAVAILABLE',
            'INTERNAL',
            'INTERNAL',
            'UNKNOWN',
        ]);
    });

    it('keeps an unknown outcome at its own status, saying only "Refused."', () => {
        expect(a2aRefusalStatus(409, 'SOMETHING_ELSE')).toEqual({ http: 409, status: 'ALREADY_EXISTS', message: 'Refused.', reason: null });
    });
});

describe('a 200 that carries no result', () => {
    it('reads as no result, and is answered as an internal error', () => {
        const res = { status: 200, outcome: 'OK', body: JSON.stringify({ jsonrpc: '2.0', id: 'x', error: { code: -1 } }) };
        expect(a2aResultOf(res)).toBeUndefined();
        expect(a2aResultOf({ status: 200, body: 'null' })).toBeUndefined();
        expect(a2aResultOf({ status: 200, body: 'not json' })).toBeUndefined();
        expect(a2aResultOf({ status: 404, body: '{"result":1}' })).toBeUndefined();
        const answer = restAnswer(res);
        expect(answer.status).toBe(500);
        expect(JSON.parse(answer.body)).toEqual({ error: { code: 500, status: 'INTERNAL', message: 'Refused.' } });
    });
});

describe('a2aStreamResults', () => {
    const collect = async (text: string) => {
        const out: unknown[] = [];
        for await (const r of a2aStreamResults(streamOf(text))) out.push(r);
        return out;
    };

    it('yields each result in order and null for a keep-alive, skipping other non-data events', async () => {
        const text = dataLine({ result: { n: 1 } }) + ':\n\n' + 'event: ping\n\n' + dataLine({ result: { n: 2 } });
        expect(await collect(text)).toEqual([{ n: 1 }, null, { n: 2 }]);
    });

    it('ends at an event that is not a result, unparsable, or a null result', async () => {
        expect(await collect(dataLine({ error: { code: 1 } }) + dataLine({ result: { n: 2 } }))).toEqual([]);
        expect(await collect('data: {broken\n\n' + dataLine({ result: { n: 2 } }))).toEqual([]);
        expect(await collect(dataLine({ result: { n: 1 } }) + dataLine({ result: null }) + dataLine({ result: { n: 3 } }))).toEqual([{ n: 1 }]);
    });
});

describe('restEventStream', () => {
    it('drops an event that is neither a data line nor a keep-alive', async () => {
        const text = 'event: ping\n\n' + dataLine({ result: { n: 1 } });
        expect(await new Response(restEventStream(streamOf(text))).text()).toBe('data: {"n":1}\n\n');
    });

    it('ends at a data line that does not parse', async () => {
        const text = 'data: {broken\n\n' + dataLine({ result: { n: 1 } });
        expect(await new Response(restEventStream(streamOf(text))).text()).toBe('');
    });
});
