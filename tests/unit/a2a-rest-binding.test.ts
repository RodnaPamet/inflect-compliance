/**
 * THE HTTP+JSON BINDING'S TRANSLATION (#6124).
 *
 * The route table is not written here: every `google.api.http` path the
 * vendored proto annotates an RPC with — the plain one and the `/{tenant}/`
 * one — is read from the proto, and must translate to that RPC. A path the
 * proto adds later fails this test until it is served or refused on purpose.
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import {
    A2A_REST_SEND_RPC_ID,
    restAnswer,
    restError,
    restEventStream,
    restToJsonRpc,
    type A2aRestMethod,
} from '@/lib/agentic/a2a/rest-binding';

const PROTO = readFileSync(path.resolve(__dirname, '../fixtures/a2a/a2a-v1.0.1.proto'), 'utf8');

/** Every (rpc, verb, path) the proto's HTTP annotations name. */
function protoRoutes(): Array<{ rpc: string; verb: A2aRestMethod; path: string }> {
    const out: Array<{ rpc: string; verb: A2aRestMethod; path: string }> = [];
    let rpc: string | null = null;
    for (const line of PROTO.split('\n')) {
        const r = /^\s*rpc (\w+)\(/.exec(line);
        if (r) rpc = r[1];
        const h = /^\s*(get|post|delete):\s*"([^"]+)"/.exec(line);
        if (h && rpc) out.push({ rpc, verb: h[1].toUpperCase() as A2aRestMethod, path: h[2] });
    }
    return out;
}

/** A proto path template with its variables filled in, as segments. */
const segmentsOf = (template: string) =>
    template
        .replace('{tenant}', 'acme')
        .replace(/\{task_id=\*\}/, 'task-1')
        .replace(/\{id=\*\}/, (_m, offset: number, whole: string) => (whole.indexOf('task-1') !== -1 && offset > whole.indexOf('task-1') ? 'cfg-1' : 'task-1'))
        .split('/')
        .filter(Boolean);

const translate = (method: A2aRestMethod, segments: string[], body = '', query = '') =>
    restToJsonRpc({ method, segments, query: new URLSearchParams(query), body, tenant: 'acme' });

const methodOf = (route: ReturnType<typeof translate>) => (route.ok ? (JSON.parse(route.body) as { method: string }).method : route.status);

describe('every path the proto annotates translates to its RPC', () => {
    const routes = protoRoutes();

    it('reads the annotations: eleven RPCs, each with a plain and a tenant path', () => {
        expect({ rpcs: new Set(routes.map((r) => r.rpc)).size, paths: routes.length }).toEqual({ rpcs: 11, paths: 22 });
    });

    it.each(protoRoutes().map((r) => [r.rpc, r.verb, r.path] as const))('%s at %s %s', (rpc, verb, template) => {
        const body = verb === 'POST' ? '{}' : '';
        expect(methodOf(translate(verb, segmentsOf(template), body))).toBe(rpc);
    });
});

describe('what the translation carries', () => {
    it('places a POST body into params as received, under the fixed send id', () => {
        const body = '{ "message": { "messageId": "m1" } }';
        const route = translate('POST', ['message:send'], body);
        expect(route.ok && route.body).toBe(
            `{"jsonrpc":"2.0","id":"${A2A_REST_SEND_RPC_ID}","method":"SendMessage","params":${body}}`,
        );
    });

    it('refuses a body that is not one whole JSON value, so it cannot add members to the envelope', () => {
        expect(translate('POST', ['message:send'], '{}, "method": "GetTask"')).toEqual({ ok: false, status: 400 });
    });

    it('gives every read a fresh id, so polling a task is not a replay', () => {
        const a = translate('GET', ['tasks', 'task-1']);
        const b = translate('GET', ['tasks', 'task-1']);
        expect(a.ok && b.ok && JSON.parse(a.body).id !== JSON.parse(b.body).id).toBe(true);
    });

    it('reads numbers from the query as numbers, and refuses a repeated or non-numeric one', () => {
        const route = translate('GET', ['tasks', 'task-1'], '', 'historyLength=5');
        expect(route.ok && JSON.parse(route.body).params).toEqual({ id: 'task-1', historyLength: 5 });
        expect([translate('GET', ['tasks', 'task-1'], '', 'historyLength=x'), translate('GET', ['tasks'], '', 'a=1&a=2')]).toEqual([
            { ok: false, status: 404 },
            { ok: false, status: 404 },
        ]);
    });

    it('answers 404 for a path that names no operation and 405 for the wrong verb', () => {
        expect([translate('GET', ['nothing']), translate('GET', ['message:send']), translate('DELETE', ['tasks', 'task-1'])]).toEqual([
            { ok: false, status: 404 },
            { ok: false, status: 405 },
            { ok: false, status: 405 },
        ]);
    });
});

describe('answers', () => {
    it('a result is sent alone, with no JSON-RPC envelope', () => {
        const res = restAnswer({ status: 200, outcome: 'OK', body: JSON.stringify({ jsonrpc: '2.0', id: 'x', result: { task: { id: 't' } } }) });
        expect(res).toEqual({ status: 200, body: '{"task":{"id":"t"}}' });
    });

    it('a spec error is google.rpc.Status with ErrorInfo, at the HTTP status §5.4 gives it', () => {
        const cases = ['TASK_NOT_FOUND', 'UnsupportedOperationError', 'PushNotificationNotSupportedError', 'VersionNotSupportedError'].map(
            (outcome) => {
                const res = restAnswer({ status: 403, outcome, body: '' });
                const error = JSON.parse(res.body).error;
                return { status: res.status, code: error.code, reason: error.details[0].reason, domain: error.details[0].domain };
            },
        );
        expect(cases).toEqual([
            { status: 404, code: 404, reason: 'TASK_NOT_FOUND', domain: 'a2a-protocol.org' },
            { status: 400, code: 400, reason: 'UNSUPPORTED_OPERATION', domain: 'a2a-protocol.org' },
            { status: 400, code: 400, reason: 'PUSH_NOTIFICATION_NOT_SUPPORTED', domain: 'a2a-protocol.org' },
            { status: 400, code: 400, reason: 'VERSION_NOT_SUPPORTED', domain: 'a2a-protocol.org' },
        ]);
    });

    it('any other refusal keeps its status and names no reason', () => {
        const res = restAnswer({ status: 401, outcome: 'BAD_CREDENTIAL', body: '' });
        expect({ status: res.status, body: JSON.parse(res.body) }).toEqual({
            status: 401,
            body: { error: { code: 401, status: 'UNAUTHENTICATED', message: 'Refused.' } },
        });
        expect(JSON.parse(restError(429, 'QUOTA').body).error.status).toBe('RESOURCE_EXHAUSTED');
    });
});

describe('a stream', () => {
    const streamOf = (text: string) =>
        new ReadableStream<Uint8Array>({
            start(controller) {
                // Split mid-event, as a network would.
                const bytes = new TextEncoder().encode(text);
                controller.enqueue(bytes.slice(0, 7));
                controller.enqueue(bytes.slice(7));
                controller.close();
            },
        });

    it('carries each result alone, and passes a keep-alive through', async () => {
        const source = `data: ${JSON.stringify({ jsonrpc: '2.0', id: 'x', result: { task: { id: 't1' } } })}\n\n:\n\n`
            + `data: ${JSON.stringify({ jsonrpc: '2.0', id: 'x', result: { task: { id: 't2' } } })}\n\n`;
        const out = await new Response(restEventStream(streamOf(source))).text();
        expect(out).toBe('data: {"task":{"id":"t1"}}\n\n:\n\ndata: {"task":{"id":"t2"}}\n\n');
    });

    it('ends at an event that is not a result rather than passing it on', async () => {
        const source = `data: ${JSON.stringify({ jsonrpc: '2.0', id: 'x', error: { code: -32001 } })}\n\n`
            + `data: ${JSON.stringify({ jsonrpc: '2.0', id: 'x', result: { task: { id: 't2' } } })}\n\n`;
        expect(await new Response(restEventStream(streamOf(source))).text()).toBe('');
    });
});
