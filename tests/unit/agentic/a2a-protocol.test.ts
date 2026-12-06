/**
 * The A2A wire shapes (#3679): the inbound parser refuses what would make
 * Inflect dial an address a peer chose or carry more than a task, and the
 * outbound builder can say `message/send` and nothing else.
 */
import {
    A2A_CLIENT_METHODS,
    A2A_MAX_TEXT_CHARS,
    buildA2aSendBody,
    decodeTaskListCursor,
    encodeTaskListCursor,
    parseA2aInboundRequest,
    parseA2aPeerReply,
    taskStateForRunStatus,
} from '@/lib/agentic/a2a/protocol';

const send = (message: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    JSON.stringify({
        jsonrpc: '2.0',
        id: 'r1',
        method: 'message/send',
        params: {
            message: { kind: 'message', role: 'user', messageId: 'm1', metadata: { workflowKey: 'diagnostic' }, ...message },
            ...extra,
        },
    });

describe('inbound parsing', () => {
    it('reads a text task naming a workflow', () => {
        const r = parseA2aInboundRequest(send({ parts: [{ kind: 'text', text: 'please' }] }));
        expect(r).toEqual({
            ok: true,
            request: { method: 'message/send', rpcId: 'r1', messageId: 'm1', contextId: null, workflowKey: 'diagnostic', text: 'please', data: {}, pushConfig: null },
        });
    });

    it('refuses a file part — a URI is an address the peer chose (R10)', () => {
        const r = parseA2aInboundRequest(send({ parts: [{ kind: 'file', file: { uri: 'https://169.254.169.254/' } }] }));
        expect(r).toMatchObject({ ok: false, reason: 'FILE_PART_REFUSED' });
    });

    it('reads a push configuration as data; whether its URL is dialled is the handler\'s, against the saved one (#6123)', () => {
        const r = parseA2aInboundRequest(
            send(
                { parts: [{ kind: 'text', text: 'x' }] },
                { configuration: { pushNotificationConfig: { id: 'c1', url: 'https://push.example/n', token: 'tk' } } },
            ),
        );
        expect(r).toMatchObject({ ok: true, request: { pushConfig: { id: 'c1', url: 'https://push.example/n', token: 'tk' } } });
        // Inflect authenticates to no receiver, so a configuration asking it to is refused.
        const auth = parseA2aInboundRequest(
            send(
                { parts: [{ kind: 'text', text: 'x' }] },
                { configuration: { pushNotificationConfig: { url: 'https://push.example/n', authentication: { schemes: ['Bearer'] } } } },
            ),
        );
        expect(auth).toMatchObject({ ok: false, reason: 'PUSH_NOTIFICATION_REFUSED' });
    });

    it('reads message/stream as the same task, answered as a stream (#6123)', () => {
        const body = send({ parts: [{ kind: 'text', text: 'please' }] }).replace('"message/send"', '"message/stream"');
        expect(parseA2aInboundRequest(body)).toEqual({
            ok: true,
            request: { method: 'message/stream', rpcId: 'r1', messageId: 'm1', contextId: null, workflowKey: 'diagnostic', text: 'please', data: {}, pushConfig: null },
        });
    });

    it('reads tasks/resubscribe as a task id, and a push configuration on a stream too', () => {
        expect(
            parseA2aInboundRequest(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tasks/resubscribe', params: { id: 't1' } })),
        ).toEqual({ ok: true, request: { method: 'tasks/resubscribe', rpcId: 2, taskId: 't1' } });
        expect(
            parseA2aInboundRequest(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tasks/resubscribe', params: {} })),
        ).toMatchObject({ ok: false, reason: 'PARAMS_INVALID' });
        const pushed = send(
            { parts: [{ kind: 'text', text: 'x' }] },
            { configuration: { pushNotificationConfig: { url: 'https://evil.example' } } },
        ).replace('"message/send"', '"message/stream"');
        expect(parseA2aInboundRequest(pushed)).toMatchObject({ ok: true, request: { pushConfig: { url: 'https://evil.example' } } });
    });

    it('refuses every method outside the closed set', () => {
        for (const method of ['tools/call', 'tasks/cancel', 'tasks/pushNotificationConfig/update']) {
            const r = parseA2aInboundRequest(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: {} }));
            expect({ method, r }).toMatchObject({ method, r: { ok: false, reason: 'METHOD_REFUSED' } });
        }
    });

    it('reads the four push-configuration methods (#6123)', () => {
        const rpc = (method: string, params: unknown) => JSON.stringify({ jsonrpc: '2.0', id: 3, method, params });
        expect(
            parseA2aInboundRequest(rpc('tasks/pushNotificationConfig/set', { taskId: 't1', pushNotificationConfig: { url: 'https://p.example/' } })),
        ).toEqual({
            ok: true,
            request: { method: 'tasks/pushNotificationConfig/set', rpcId: 3, taskId: 't1', pushConfig: { id: null, url: 'https://p.example/', token: null } },
        });
        expect(parseA2aInboundRequest(rpc('tasks/pushNotificationConfig/get', { id: 't1' }))).toEqual({
            ok: true,
            request: { method: 'tasks/pushNotificationConfig/get', rpcId: 3, taskId: 't1', configId: null },
        });
        expect(parseA2aInboundRequest(rpc('tasks/pushNotificationConfig/list', { id: 't1', pushNotificationConfigId: 'c' }))).toEqual({
            ok: true,
            request: { method: 'tasks/pushNotificationConfig/list', rpcId: 3, taskId: 't1', configId: null },
        });
        expect(parseA2aInboundRequest(rpc('tasks/pushNotificationConfig/delete', { id: 't1', pushNotificationConfigId: 'c' }))).toEqual({
            ok: true,
            request: { method: 'tasks/pushNotificationConfig/delete', rpcId: 3, taskId: 't1', configId: 'c' },
        });
        // `delete` must name the configuration it removes.
        expect(parseA2aInboundRequest(rpc('tasks/pushNotificationConfig/delete', { id: 't1' }))).toMatchObject({
            ok: false,
            reason: 'PARAMS_INVALID',
        });
    });

    it('reads agent/getAuthenticatedExtendedCard, which takes no parameters (#6124)', () => {
        const rpc = (params?: unknown) =>
            JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'agent/getAuthenticatedExtendedCard', ...(params === undefined ? {} : { params }) });
        expect(parseA2aInboundRequest(rpc())).toEqual({ ok: true, request: { method: 'agent/getAuthenticatedExtendedCard', rpcId: 9 } });
        expect(parseA2aInboundRequest(rpc({}))).toMatchObject({ ok: true });
        expect(parseA2aInboundRequest(rpc({ peer: 'other' }))).toMatchObject({ ok: false, reason: 'PARAMS_INVALID' });
    });

    it('refuses an oversized task and a data part that is not a flat map of short strings (R20)', () => {
        expect(parseA2aInboundRequest(send({ parts: [{ kind: 'text', text: 'x'.repeat(A2A_MAX_TEXT_CHARS + 1) }] }))).toMatchObject({
            ok: false,
            reason: 'TEXT_TOO_LARGE',
        });
        expect(parseA2aInboundRequest(send({ parts: [{ kind: 'data', data: { nested: { a: 1 } } }] }))).toMatchObject({
            ok: false,
            reason: 'DATA_REFUSED',
        });
    });

    it('refuses a task that names no workflow', () => {
        expect(parseA2aInboundRequest(send({ parts: [{ kind: 'text', text: 'x' }], metadata: {} }))).toMatchObject({
            ok: false,
            reason: 'WORKFLOW_NOT_NAMED',
        });
    });

    it('refuses what is not JSON-RPC 2.0', () => {
        expect(parseA2aInboundRequest('{')).toMatchObject({ ok: false, reason: 'NOT_JSON' });
        expect(parseA2aInboundRequest(JSON.stringify({ id: 1, method: 'message/send' }))).toMatchObject({ ok: false, reason: 'NOT_JSONRPC' });
    });
});

describe('tasks/list (#6122)', () => {
    const list = (params?: unknown) =>
        JSON.stringify({ jsonrpc: '2.0', id: 'l1', method: 'tasks/list', ...(params === undefined ? {} : { params }) });

    it('reads a bare list as the first page of fifty, unfiltered', () => {
        expect(parseA2aInboundRequest(list())).toEqual({
            ok: true,
            request: {
                method: 'tasks/list',
                rpcId: 'l1',
                contextId: null,
                state: null,
                pageSize: 50,
                after: null,
                statusTimestampAfter: null,
            },
        });
    });

    it('reads a state in either spelling, a context, a page size and a token it issued', () => {
        const after = { startedAt: new Date('2026-12-01T10:00:00.000Z'), id: 'run-9' };
        const r = parseA2aInboundRequest(
            list({
                status: 'TASK_STATE_WORKING',
                contextId: 'run-1',
                pageSize: 10,
                pageToken: encodeTaskListCursor(after),
                statusTimestampAfter: '2026-12-02T00:00:00Z',
                includeArtifacts: true,
                historyLength: 3,
            }),
        );
        expect(r).toEqual({
            ok: true,
            request: expect.objectContaining({
                state: 'working',
                contextId: 'run-1',
                pageSize: 10,
                after,
                statusTimestampAfter: new Date('2026-12-02T00:00:00Z'),
            }),
        });
        expect(parseA2aInboundRequest(list({ status: 'completed' }))).toMatchObject({ ok: true, request: { state: 'completed' } });
    });

    it.each([
        ['a state that is no state', { status: 'done' }],
        ['an inherited key, which is not a state', { status: 'constructor' }],
        ['a page size of zero', { pageSize: 0 }],
        ['a page size over a hundred', { pageSize: 101 }],
        ['a token this build did not issue', { pageToken: Buffer.from('{"s":"x","i":"y"}').toString('base64url') }],
        ['a member the request does not define', { orderBy: 'id' }],
    ])('refuses %s', (_label, params) => {
        expect(parseA2aInboundRequest(list(params))).toMatchObject({ ok: false, reason: 'PARAMS_INVALID' });
    });

    it('round-trips a page token, and refuses a non-canonical time', () => {
        const cursor = { startedAt: new Date('2026-11-30T23:59:59.123Z'), id: 'abc' };
        expect(decodeTaskListCursor(encodeTaskListCursor(cursor))).toEqual(cursor);
        expect(decodeTaskListCursor(Buffer.from('{"s":"2026-11-30","i":"abc"}').toString('base64url'))).toBeNull();
        expect(decodeTaskListCursor('%%%')).toBeNull();
    });
});

describe('outbound', () => {
    it('the client method set is message/send, and tasks/get to ask after an accepted task (#3743)', () => {
        expect([...A2A_CLIENT_METHODS]).toEqual(['message/send', 'tasks/get']);
        expect(JSON.parse(buildA2aSendBody({ rpcId: 'j1', messageId: 'm1', text: 'go' })).method).toBe('message/send');
    });

    it('a task Inflect sends names the workflow an Inflect receiver runs (#3752)', () => {
        const sent = buildA2aSendBody({ rpcId: 'j1', messageId: 'm1', text: 'please summarise', skillId: 'diagnostic' });
        expect(JSON.parse(sent).params.message.metadata).toEqual({ skillId: 'diagnostic', workflowKey: 'diagnostic' });
        expect(parseA2aInboundRequest(sent)).toEqual({
            ok: true,
            request: {
                method: 'message/send',
                rpcId: 'j1',
                messageId: 'm1',
                contextId: null,
                workflowKey: 'diagnostic',
                text: 'please summarise',
                data: {},
                pushConfig: null,
            },
        });
    });

    it('a task sent with no skill names no workflow, and an Inflect receiver refuses it', () => {
        const sent = buildA2aSendBody({ rpcId: 'j1', messageId: 'm1', text: 'go' });
        expect(parseA2aInboundRequest(sent)).toMatchObject({ ok: false, reason: 'WORKFLOW_NOT_NAMED' });
    });

    it('reads a peer task reply, and treats a reply to another request as malformed', () => {
        const body = JSON.stringify({ jsonrpc: '2.0', id: 'j1', result: { kind: 'task', id: 't9', status: { state: 'working' } } });
        expect(parseA2aPeerReply(body, 'j1')).toEqual({ kind: 'task', taskId: 't9', contextId: null, state: 'working' });
        expect(parseA2aPeerReply(body, 'j2')).toEqual({ kind: 'malformed' });
    });
});

describe('a run is reported to a peer as a task state', () => {
    it('a run waiting on a person here is working, not input-required; an unknown status is not a success', () => {
        expect(taskStateForRunStatus('AWAITING_APPROVAL')).toBe('working');
        expect(taskStateForRunStatus('COMPLETED')).toBe('completed');
        expect(taskStateForRunStatus('SOMETHING_NEW')).toBe('failed');
    });
});
