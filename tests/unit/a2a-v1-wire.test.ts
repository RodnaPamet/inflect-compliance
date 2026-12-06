/**
 * A v1.0 HOST CONSUMER'S MESSAGES IN v1.0'S SHAPES (#6149).
 *
 * Both directions, held to the vendored proto rather than to a list written
 * here: every member an answer carries must be a field of the message it is,
 * every role a value of `Role`, and every part exactly one member of `Part`'s
 * oneof. A request a strict v1.0 client sends must parse, and a v0.3 caller
 * must be untouched.
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { parseA2aInboundRequest } from '@/lib/agentic/a2a/protocol';
import { V1_METHOD_ALIASES } from '@/lib/agentic/a2a/version';
import {
    v1MessageToV03,
    v1SendMessageResponse,
    v1StreamResponse,
    v1WireTask,
} from '@/lib/agentic/a2a/v1-wire';
import { jsonName, protoEnumValues, protoMessages } from '../helpers/proto-messages';

const PROTO = readFileSync(path.resolve(__dirname, '../fixtures/a2a/a2a-v1.0.1.proto'), 'utf8');
const MESSAGES = protoMessages(PROTO);
const fieldsOf = (message: string) => (MESSAGES.get(message) ?? []).map((f) => jsonName(f.name));
const PART_CONTENT = ['text', 'raw', 'url', 'data'];

/** A task exactly as `taskFor` builds one for a v1.0 host caller, its state already relabelled. */
const TASK = {
    kind: 'task',
    id: 'run-1',
    contextId: 'run-1',
    status: {
        state: 'TASK_STATE_COMPLETED',
        timestamp: '2026-12-06T12:00:00.000Z',
        message: {
            kind: 'message',
            role: 'agent',
            messageId: 'run-1:answer',
            parts: [{ kind: 'text', text: 'Reviewed: nothing found.' }],
        },
    },
    artifacts: [
        {
            artifactId: 'run-1:proposals',
            name: 'inflect-run-proposals',
            parts: [{ kind: 'data', data: { runStatus: 'COMPLETED', proposals: [], note: 'n' } }],
        },
    ],
};

/** Every place a member of the projected task could break the proto, with what it is. */
function violations(task: Record<string, unknown>): string[] {
    const out: string[] = [];
    const only = (where: string, value: Record<string, unknown>, message: string) => {
        for (const k of Object.keys(value)) if (!fieldsOf(message).includes(k)) out.push(`${where}.${k}`);
    };
    const part = (where: string, p: Record<string, unknown>) => {
        only(where, p, 'Part');
        if (PART_CONTENT.filter((k) => p[k] !== undefined).length !== 1) out.push(`${where}: not one content member`);
    };
    only('task', task, 'Task');
    const status = task.status as Record<string, unknown>;
    only('task.status', status, 'TaskStatus');
    const message = status.message as Record<string, unknown>;
    only('task.status.message', message, 'Message');
    if (!protoEnumValues(PROTO, 'Role').includes(message.role as string)) out.push(`role ${String(message.role)}`);
    (message.parts as Record<string, unknown>[]).forEach((p, i) => part(`task.status.message.parts[${i}]`, p));
    (task.artifacts as Record<string, unknown>[]).forEach((a, i) => {
        only(`task.artifacts[${i}]`, a, 'Artifact');
        (a.parts as Record<string, unknown>[]).forEach((p, j) => part(`task.artifacts[${i}].parts[${j}]`, p));
    });
    return out;
}

describe('an answer leaves in v1.0 shapes', () => {
    it('reads the proto it is checked against', () => {
        expect(['Task', 'TaskStatus', 'Message', 'Part', 'Artifact', 'SendMessageResponse', 'StreamResponse'].map((m) => MESSAGES.has(m))).toEqual(
            [true, true, true, true, true, true, true],
        );
    });

    it('a Task carries only proto fields, a v1.0 role and one-member parts', () => {
        expect(violations(v1WireTask(TASK) as Record<string, unknown>)).toEqual([]);
    });

    it('the v0.3 task it is made from would not pass, so the check can fail', () => {
        expect(violations(TASK)).toEqual(
            expect.arrayContaining(['task.kind', 'task.status.message.kind', 'role agent', 'task.status.message.parts[0].kind']),
        );
    });

    it('relabels and drops, and says nothing the task did not', () => {
        const wire = v1WireTask(TASK) as typeof TASK;
        expect(wire.status.message.role).toBe('ROLE_AGENT');
        expect(wire.status.message.parts).toEqual([{ text: 'Reviewed: nothing found.' }]);
        expect(wire.artifacts[0].parts).toEqual([{ data: TASK.artifacts[0].parts[0].data }]);
        expect({ id: wire.id, contextId: wire.contextId, state: wire.status.state }).toEqual({
            id: 'run-1',
            contextId: 'run-1',
            state: 'TASK_STATE_COMPLETED',
        });
    });

    it('SendMessage answers the oneof SendMessageResponse, and each streamed event StreamResponse', () => {
        const send = v1SendMessageResponse(TASK);
        const event = v1StreamResponse(TASK);
        expect({
            send: Object.keys(send).every((k) => fieldsOf('SendMessageResponse').includes(k)),
            event: Object.keys(event).every((k) => fieldsOf('StreamResponse').includes(k)),
            keys: [Object.keys(send), Object.keys(event)],
        }).toEqual({ send: true, event: true, keys: [['task'], ['task']] });
        expect(violations(send.task as Record<string, unknown>)).toEqual([]);
    });
});

describe('a request arrives in v1.0 shapes', () => {
    const v1 = { tenant: 'acme' };
    const send = (message: unknown, extra: Record<string, unknown> = {}) =>
        JSON.stringify({ jsonrpc: '2.0', id: 'r1', method: 'SendMessage', params: { message, ...extra } });
    const STRICT = {
        messageId: 'm1',
        role: 'ROLE_USER',
        parts: [{ text: 'Review this.' }, { data: { ref: 'PO-1' } }],
        metadata: { workflowKey: 'sap-transaction-review' },
    };

    it('a strict v1.0 SendMessage parses into the task it names', () => {
        const parsed = parseA2aInboundRequest(send(STRICT, { tenant: 'acme', configuration: { returnImmediately: true } }), V1_METHOD_ALIASES, v1);
        expect(parsed).toMatchObject({
            ok: true,
            request: { method: 'message/send', text: 'Review this.', data: { ref: 'PO-1' }, workflowKey: 'sap-transaction-review' },
        });
    });

    it('a v0.3-shaped message is still read under v1.0', () => {
        const v03 = { kind: 'message', role: 'user', messageId: 'm1', parts: [{ kind: 'text', text: 'x' }], metadata: STRICT.metadata };
        expect(parseA2aInboundRequest(send(v03), V1_METHOD_ALIASES, v1).ok).toBe(true);
    });

    it('a file part is refused by name, in either spelling', () => {
        expect(
            ['url', 'raw'].map((k) => {
                const parsed = parseA2aInboundRequest(send({ ...STRICT, parts: [{ [k]: 'x' }] }), V1_METHOD_ALIASES, v1);
                return parsed.ok ? 'ok' : parsed.reason;
            }),
        ).toEqual(['FILE_PART_REFUSED', 'FILE_PART_REFUSED']);
    });

    it('refuses another workspace\'s tenant, an unknown role and a part with two contents', () => {
        const reasons = [
            send(STRICT, { tenant: 'globex' }),
            send({ ...STRICT, role: 'ROLE_UNSPECIFIED' }),
            send({ ...STRICT, parts: [{ text: 'a', data: { b: 'c' } }] }),
            send(STRICT, { configuration: { returnImmediately: 'yes' } }),
        ].map((body) => {
            const parsed = parseA2aInboundRequest(body, V1_METHOD_ALIASES, v1);
            return parsed.ok ? 'ok' : parsed.reason;
        });
        expect(reasons).toEqual(['PARAMS_INVALID', 'PARAMS_INVALID', 'PARAMS_INVALID', 'PARAMS_INVALID']);
    });

    it('GetTask and SubscribeToTask take the interface\'s tenant', () => {
        const get = (tenant: string) =>
            parseA2aInboundRequest(
                JSON.stringify({ jsonrpc: '2.0', id: 'g', method: 'GetTask', params: { tenant, id: 'run-1' } }),
                V1_METHOD_ALIASES,
                v1,
            ).ok;
        expect({ own: get('acme'), other: get('globex') }).toEqual({ own: true, other: false });
    });

    it('a v0.3 caller is untouched: a v1.0 message is not read without the negotiation', () => {
        const parsed = parseA2aInboundRequest(
            JSON.stringify({ jsonrpc: '2.0', id: 'r1', method: 'message/send', params: { message: STRICT } }),
        );
        expect(parsed.ok).toBe(false);
        expect(v1MessageToV03({ kind: 'message' })).toEqual({ kind: 'message' });
    });
});
