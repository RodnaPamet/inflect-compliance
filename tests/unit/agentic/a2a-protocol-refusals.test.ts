/**
 * The A2A wire's refusals, one per way a peer's request or reply can be wrong.
 *
 * `a2a-protocol.test.ts` reads the shapes a peer is allowed to send. This file
 * holds the other half: every malformed parameter set, part, page token and
 * reply is refused by name, and a well-formed one carries exactly the fields
 * the handler reads.
 */
import {
    A2A_MAX_DATA_KEYS,
    buildA2aSendBody,
    buildA2aTaskGetBody,
    decodeTaskListCursor,
    parseA2aInboundRequest,
    parseA2aPeerReply,
} from '@/lib/agentic/a2a/protocol';

function rpc(method: string, params?: unknown): string {
    return JSON.stringify(
        params === undefined ? { jsonrpc: '2.0', id: 'r9', method } : { jsonrpc: '2.0', id: 'r9', method, params },
    );
}

function sendWith(message: Record<string, unknown>): string {
    return rpc('message/send', {
        message: { kind: 'message', role: 'user', messageId: 'm9', metadata: { workflowKey: 'triage' }, ...message },
    });
}

const tokenOf = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');

describe('a page token is one this build issued, or nothing', () => {
    it('refuses a token whose JSON is not an object', () => {
        expect(decodeTaskListCursor(tokenOf(null))).toBeNull();
        expect(decodeTaskListCursor(tokenOf(42))).toBeNull();
    });

    it('refuses a token whose members are not a time and a short id', () => {
        const at = '2026-12-01T10:00:00.000Z';
        expect(decodeTaskListCursor(tokenOf({ s: 17, i: 'run_1' }))).toBeNull();
        expect(decodeTaskListCursor(tokenOf({ s: at, i: 7 }))).toBeNull();
        expect(decodeTaskListCursor(tokenOf({ s: at, i: '' }))).toBeNull();
        expect(decodeTaskListCursor(tokenOf({ s: at, i: 'x'.repeat(129) }))).toBeNull();
        expect(decodeTaskListCursor(tokenOf({ s: at, i: 'x'.repeat(128) }))).toEqual({
            startedAt: new Date(at),
            id: 'x'.repeat(128),
        });
    });

    it('refuses a token that is not JSON at all', () => {
        expect(decodeTaskListCursor(Buffer.from('{not json', 'utf8').toString('base64url'))).toBeNull();
    });

    it('a list request carrying a token it could not have issued is refused, not read as the first page', () => {
        expect(parseA2aInboundRequest(rpc('tasks/list', { pageToken: tokenOf({ s: 'yesterday', i: 'r' }) }))).toEqual({
            ok: false,
            reason: 'PARAMS_INVALID',
            rpcId: 'r9',
        });
    });
});

describe('a v1.0 caller\'s parameters are read as v0.3 before they are judged', () => {
    const v1 = { tenant: 'acme' } as const;

    it('a list with no parameters is the first page, as for a v0.3 caller', () => {
        const r = parseA2aInboundRequest(rpc('tasks/list'), {}, v1);
        expect(r).toMatchObject({ ok: true, request: { method: 'tasks/list', contextId: null, state: null, after: null } });
    });

    it('parameters that are an array pass through untranslated and fail the strict schema', () => {
        expect(parseA2aInboundRequest(rpc('tasks/list', []), {}, v1)).toEqual({
            ok: false,
            reason: 'PARAMS_INVALID',
            rpcId: 'r9',
        });
    });

    it('a send naming this workspace but no message is refused by the send schema', () => {
        expect(parseA2aInboundRequest(rpc('message/send', { tenant: 'acme' }), {}, v1)).toEqual({
            ok: false,
            reason: 'PARAMS_INVALID',
            rpcId: 'r9',
        });
    });

    it('a request naming another workspace is refused before its method is read', () => {
        expect(parseA2aInboundRequest(rpc('tasks/list', { tenant: 'globex' }), {}, v1)).toEqual({
            ok: false,
            reason: 'PARAMS_INVALID',
            rpcId: 'r9',
        });
    });
});

describe('the push-configuration methods refuse what they cannot store', () => {
    it('a set with no task id is refused', () => {
        expect(
            parseA2aInboundRequest(rpc('tasks/pushNotificationConfig/set', { pushNotificationConfig: { url: 'https://p.example/n' } })),
        ).toEqual({ ok: false, reason: 'PARAMS_INVALID', rpcId: 'r9' });
    });

    it('a set asking Inflect to authenticate to the receiver is refused as a push, not as bad parameters', () => {
        const r = parseA2aInboundRequest(
            rpc('tasks/pushNotificationConfig/set', {
                taskId: 'task_1',
                pushNotificationConfig: { url: 'https://p.example/n', authentication: { schemes: ['Basic'] } },
            }),
        );
        expect(r).toEqual({ ok: false, reason: 'PUSH_NOTIFICATION_REFUSED', rpcId: 'r9' });
    });

    it('a set whose configuration names no URL is refused as a push', () => {
        const r = parseA2aInboundRequest(
            rpc('tasks/pushNotificationConfig/set', { taskId: 'task_1', pushNotificationConfig: { token: 'tk' } }),
        );
        expect(r).toEqual({ ok: false, reason: 'PUSH_NOTIFICATION_REFUSED', rpcId: 'r9' });
    });

    it('a get, list or delete naming no task is refused', () => {
        for (const method of [
            'tasks/pushNotificationConfig/get',
            'tasks/pushNotificationConfig/list',
            'tasks/pushNotificationConfig/delete',
        ] as const) {
            expect({ method, parse: parseA2aInboundRequest(rpc(method, { pushNotificationConfigId: 'c1' })) }).toEqual({
                method,
                parse: { ok: false, reason: 'PARAMS_INVALID', rpcId: 'r9' },
            });
        }
    });

    it('a get with an extra member is refused by the strict schema', () => {
        expect(
            parseA2aInboundRequest(rpc('tasks/pushNotificationConfig/get', { id: 'task_1', url: 'https://p.example/n' })),
        ).toEqual({ ok: false, reason: 'PARAMS_INVALID', rpcId: 'r9' });
    });
});

describe('a task\'s parts are text and a flat map of short strings, and nothing else', () => {
    it('a text part whose text is not a string is refused', () => {
        expect(parseA2aInboundRequest(sendWith({ parts: [{ kind: 'text', text: 5 }] }))).toEqual({
            ok: false,
            reason: 'PARAMS_INVALID',
            rpcId: 'r9',
        });
    });

    it('a text part carrying a member the schema does not name is refused', () => {
        expect(parseA2aInboundRequest(sendWith({ parts: [{ kind: 'text', text: 'hi', uri: 'https://x.example/' }] }))).toEqual({
            ok: false,
            reason: 'PARAMS_INVALID',
            rpcId: 'r9',
        });
    });

    it('a data part whose data is not a map is refused', () => {
        expect(parseA2aInboundRequest(sendWith({ parts: [{ kind: 'data', data: ['a', 'b'] }] }))).toEqual({
            ok: false,
            reason: 'PARAMS_INVALID',
            rpcId: 'r9',
        });
    });

    it('a data part with a key over 64 characters is refused as data', () => {
        expect(parseA2aInboundRequest(sendWith({ parts: [{ kind: 'data', data: { ['k'.repeat(65)]: 'v' } }] }))).toEqual({
            ok: false,
            reason: 'DATA_REFUSED',
            rpcId: 'r9',
        });
    });

    it('more keys than the cap across data parts is refused, and the cap itself is read', () => {
        const entries = (from: number, count: number) =>
            Object.fromEntries(Array.from({ length: count }, (_, n) => [`key${from + n}`, `v${from + n}`]));
        const atCap = parseA2aInboundRequest(
            sendWith({ parts: [{ kind: 'data', data: entries(0, A2A_MAX_DATA_KEYS) }] }),
        );
        expect(atCap).toMatchObject({ ok: true });
        if (!atCap.ok || atCap.request.method !== 'message/send') throw new Error('expected a send');
        expect(Object.keys(atCap.request.data)).toHaveLength(A2A_MAX_DATA_KEYS);

        const over = parseA2aInboundRequest(
            sendWith({
                parts: [
                    { kind: 'data', data: entries(0, A2A_MAX_DATA_KEYS - 1) },
                    { kind: 'data', data: entries(A2A_MAX_DATA_KEYS - 1, 2) },
                ],
            }),
        );
        expect(over).toEqual({ ok: false, reason: 'DATA_REFUSED', rpcId: 'r9' });
    });

    it('a part of any other kind is refused by its kind', () => {
        expect(parseA2aInboundRequest(sendWith({ parts: [{ kind: 'image', bytes: 'AAAA' }] }))).toEqual({
            ok: false,
            reason: 'PART_KIND_REFUSED',
            rpcId: 'r9',
        });
    });

    it('a task carries the context the peer named, and mixes text with data', () => {
        const r = parseA2aInboundRequest(
            sendWith({
                contextId: 'ctx_7',
                parts: [
                    { kind: 'text', text: 'first' },
                    { kind: 'data', data: { ticket: 'T-1' } },
                    { kind: 'text', text: 'second' },
                ],
            }),
        );
        expect(r).toEqual({
            ok: true,
            request: {
                method: 'message/send',
                rpcId: 'r9',
                messageId: 'm9',
                contextId: 'ctx_7',
                workflowKey: 'triage',
                text: 'first\n\nsecond',
                data: { ticket: 'T-1' },
                pushConfig: null,
            },
        });
    });

    it('a workflow key of only spaces, or over 128 characters, names no workflow', () => {
        for (const workflowKey of ['   ', 'w'.repeat(129)]) {
            const r = parseA2aInboundRequest(sendWith({ metadata: { workflowKey }, parts: [{ kind: 'text', text: 'x' }] }));
            expect({ length: workflowKey.length, r }).toEqual({
                length: workflowKey.length,
                r: { ok: false, reason: 'WORKFLOW_NOT_NAMED', rpcId: 'r9' },
            });
        }
    });
});

describe('the bodies Inflect sends', () => {
    it('a send continuing a peer\'s context and task names both', () => {
        const body = JSON.parse(
            buildA2aSendBody({ rpcId: 'o1', messageId: 'm1', text: 'more', contextId: 'ctx_1', taskId: 'task_1' }),
        ) as { params: { message: Record<string, unknown> } };
        expect(body.params.message).toEqual({
            kind: 'message',
            role: 'user',
            messageId: 'm1',
            parts: [{ kind: 'text', text: 'more' }],
            contextId: 'ctx_1',
            taskId: 'task_1',
        });
    });

    it('an empty context or task id is left out rather than sent empty', () => {
        const body = JSON.parse(buildA2aSendBody({ rpcId: 'o1', messageId: 'm1', text: 'x', contextId: '', taskId: null })) as {
            params: { message: Record<string, unknown> };
        };
        expect(Object.keys(body.params.message).sort()).toEqual(['kind', 'messageId', 'parts', 'role']);
    });

    it('a tasks/get asks for the peer\'s task by id and nothing else', () => {
        expect(JSON.parse(buildA2aTaskGetBody({ rpcId: 'g1', taskId: 'task_9' }))).toEqual({
            jsonrpc: '2.0',
            id: 'g1',
            method: 'tasks/get',
            params: { id: 'task_9' },
        });
    });
});

describe('a peer\'s reply is read for the fields the journal settles on, and nothing else', () => {
    const reply = (rest: Record<string, unknown>) => JSON.stringify({ jsonrpc: '2.0', id: 'o1', ...rest });

    it('a body that is JSON but not an object is malformed', () => {
        expect(parseA2aPeerReply('null', 'o1')).toEqual({ kind: 'malformed' });
        expect(parseA2aPeerReply('7', 'o1')).toEqual({ kind: 'malformed' });
        expect(parseA2aPeerReply('not json', 'o1')).toEqual({ kind: 'malformed' });
    });

    it('a reply that is not JSON-RPC 2.0 is malformed', () => {
        expect(parseA2aPeerReply(JSON.stringify({ jsonrpc: '1.0', id: 'o1', result: { kind: 'message' } }), 'o1')).toEqual({
            kind: 'malformed',
        });
    });

    it('an error is read by its numeric code, and a code that is not a number reads as 0', () => {
        expect(parseA2aPeerReply(reply({ error: { code: -32001, message: 'no such task' } }), 'o1')).toEqual({
            kind: 'error',
            code: -32001,
        });
        expect(parseA2aPeerReply(reply({ error: { code: 'E_BUSY' } }), 'o1')).toEqual({ kind: 'error', code: 0 });
    });

    it('an error member that is not an object is not an error, and with no result the reply is malformed', () => {
        expect(parseA2aPeerReply(reply({ error: 'boom' }), 'o1')).toEqual({ kind: 'malformed' });
    });

    it('a reply with no result, or a result that is not an object, is malformed', () => {
        expect(parseA2aPeerReply(reply({}), 'o1')).toEqual({ kind: 'malformed' });
        expect(parseA2aPeerReply(reply({ result: 'done' }), 'o1')).toEqual({ kind: 'malformed' });
    });

    it('a message result is a message, whatever else it carries', () => {
        expect(parseA2aPeerReply(reply({ result: { kind: 'message', parts: [{ kind: 'text', text: 'hi' }] } }), 'o1')).toEqual({
            kind: 'message',
        });
    });

    it('a task result keeps its context, each field cut to its column', () => {
        expect(
            parseA2aPeerReply(
                reply({ result: { kind: 'task', id: 't'.repeat(200), contextId: 'c'.repeat(200), status: { state: 's'.repeat(40) } } }),
                'o1',
            ),
        ).toEqual({ kind: 'task', taskId: 't'.repeat(128), contextId: 'c'.repeat(128), state: 's'.repeat(32) });
    });

    it('a task result with no status, no readable state, or another kind, is malformed', () => {
        expect(parseA2aPeerReply(reply({ result: { kind: 'task', id: 'task_1', status: {} } }), 'o1')).toEqual({
            kind: 'malformed',
        });
        expect(parseA2aPeerReply(reply({ result: { kind: 'task', id: 'task_1' } }), 'o1')).toEqual({ kind: 'malformed' });
        expect(parseA2aPeerReply(reply({ result: { kind: 'task', id: 9, status: { state: 'working' } } }), 'o1')).toEqual({
            kind: 'malformed',
        });
        expect(parseA2aPeerReply(reply({ result: { kind: 'artifact' } }), 'o1')).toEqual({ kind: 'malformed' });
    });
});
