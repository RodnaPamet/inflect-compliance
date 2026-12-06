/**
 * THE gRPC BINDING'S TRANSLATION AND CODEC (#6124).
 *
 * The listener's own behaviour, over a real socket and the real core, is
 * `tests/integration/a2a-host-consumer-admission.test.ts`. This holds the
 * pieces it is built from: a call becomes the v1.0 JSON-RPC request it means,
 * a refusal becomes the gRPC status §5.4 gives it with `ErrorInfo` only for the
 * spec's own errors, and the codec reads and writes the proto's own JSON.
 */
import { A2A_GRPC_SEND_RPC_ID, GRPC_CODE, grpcRefusal, grpcToJsonRpc } from '@/lib/agentic/a2a/grpc-binding';
import { a2aGrpcMethods, decodeGrpcStatusDetails, grpcStatusDetails } from '@/lib/agentic/a2a/grpc-codec';

const method = (name: string) => {
    const found = a2aGrpcMethods().find((m) => m.name === name);
    if (!found) throw new Error(`no ${name}`);
    return found;
};

describe('a call becomes the JSON-RPC request it means', () => {
    it('the RPC name is the method, the message is params, tenant included', () => {
        const route = grpcToJsonRpc('GetTask', { tenant: 'acme', id: 'run-1' });
        expect(route.ok && { tenantSlug: route.tenantSlug, body: JSON.parse(route.body) }).toMatchObject({
            tenantSlug: 'acme',
            body: { jsonrpc: '2.0', method: 'GetTask', params: { tenant: 'acme', id: 'run-1' } },
        });
    });

    it('a send keeps one id, so the same message is a replay; a read gets a fresh one', () => {
        const idOf = (m: string) => {
            const route = grpcToJsonRpc(m, { tenant: 'acme' });
            return route.ok ? (JSON.parse(route.body) as { id: string }).id : null;
        };
        expect([idOf('SendMessage'), idOf('SendStreamingMessage')]).toEqual([A2A_GRPC_SEND_RPC_ID, A2A_GRPC_SEND_RPC_ID]);
        expect(idOf('GetTask')).not.toBe(idOf('GetTask'));
    });

    it('a missing or malformed tenant is refused INVALID_ARGUMENT before the core is asked', () => {
        const codes = [{}, { tenant: '' }, { tenant: 'Acme Corp' }, { tenant: 7 }, null, []].map((request) => {
            const route = grpcToJsonRpc('GetTask', request);
            return route.ok ? 'ok' : route.refused.code;
        });
        expect(codes).toEqual(Array(6).fill(GRPC_CODE.INVALID_ARGUMENT));
    });
});

describe('a refusal becomes the status §5.4 gives it', () => {
    it('the spec\'s errors carry their code and reason; anything else names none', () => {
        const cases = (
            [
                [404, 'TASK_NOT_FOUND'],
                [400, 'UnsupportedOperationError'],
                [400, 'PushNotificationNotSupportedError'],
                [400, 'VersionNotSupportedError'],
                [401, 'BAD_CREDENTIAL'],
                [403, 'PUSH_NOTIFICATION_REFUSED'],
                [429, 'QUOTA'],
                [413, null],
                [500, null],
            ] as const
        ).map(([http, outcome]) => {
            const r = grpcRefusal(http, outcome);
            return [r.code, r.status.reason];
        });
        expect(cases).toEqual([
            [GRPC_CODE.NOT_FOUND, 'TASK_NOT_FOUND'],
            [GRPC_CODE.FAILED_PRECONDITION, 'UNSUPPORTED_OPERATION'],
            [GRPC_CODE.FAILED_PRECONDITION, 'PUSH_NOTIFICATION_NOT_SUPPORTED'],
            [GRPC_CODE.FAILED_PRECONDITION, 'VERSION_NOT_SUPPORTED'],
            [GRPC_CODE.UNAUTHENTICATED, null],
            [GRPC_CODE.PERMISSION_DENIED, null],
            [GRPC_CODE.RESOURCE_EXHAUSTED, null],
            [GRPC_CODE.RESOURCE_EXHAUSTED, null],
            [GRPC_CODE.INTERNAL, null],
        ]);
    });

    it('the trailer is a google.rpc.Status whose ErrorInfo names the A2A domain', () => {
        const spec = grpcRefusal(404, 'TASK_NOT_FOUND');
        expect(decodeGrpcStatusDetails(grpcStatusDetails(spec.code, spec.status))).toEqual({
            code: GRPC_CODE.NOT_FOUND,
            message: spec.status.message,
            details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'TASK_NOT_FOUND', domain: 'a2a-protocol.org' }],
        });
        const other = grpcRefusal(401, 'BAD_CREDENTIAL');
        expect(decodeGrpcStatusDetails(grpcStatusDetails(other.code, other.status))).toEqual({
            code: GRPC_CODE.UNAUTHENTICATED,
            message: 'Refused.',
        });
    });
});

describe('the codec speaks the proto\'s own JSON', () => {
    it('a request round-trips through protobuf, Struct and enums by name', () => {
        const request = {
            tenant: 'acme',
            message: {
                messageId: 'm1',
                role: 'ROLE_USER',
                parts: [{ text: 'Review this.' }, { data: { ref: 'PO-1', lines: [1, 2], nested: { ok: true, none: null } } }],
                metadata: { workflowKey: 'sap-transaction-review' },
            },
            configuration: { returnImmediately: true },
        };
        const m = method('SendMessage');
        expect(m.decodeRequest(m.encodeRequest(request))).toEqual(request);
    });

    it('an answer round-trips too, with its timestamp in RFC 3339', () => {
        const task = {
            id: 'run-1',
            contextId: 'run-1',
            status: { state: 'TASK_STATE_COMPLETED', timestamp: '2026-12-06T12:00:00Z' },
        };
        const m = method('GetTask');
        expect(m.decodeResponse(m.encodeResponse(task))).toEqual(task);
    });

    it('an answer member the proto does not define is an error, not a dropped field', () => {
        expect(() => method('GetTask').encodeResponse({ id: 'run-1', kind: 'task' })).toThrow(/unknown field/);
    });

    it('bytes that are not the request do not decode', () => {
        expect(() => method('SendMessage').decodeRequest(Buffer.from([0xff, 0xff, 0xff]))).toThrow();
    });
});
