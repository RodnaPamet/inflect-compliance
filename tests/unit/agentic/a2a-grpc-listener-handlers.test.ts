/**
 * The A2A gRPC listener's handlers, driven without a socket: grpc-js's Server
 * is replaced by a recorder, so each RPC's handler is called directly with a
 * fake call. Pins what the door sends for every answer the core can give —
 * a refusal, one result, a stream — and what it refuses before asking it.
 */
import { EventEmitter } from 'node:events';

jest.mock('@grpc/grpc-js', () => {
    const actual = jest.requireActual('@grpc/grpc-js');
    class MockServer {
        static instances: MockServer[] = [];
        options: Record<string, unknown>;
        definition: Record<string, unknown> = {};
        implementation: Record<string, unknown> = {};
        bindError: Error | null = null;
        bound: { address: string; credentials: unknown } | null = null;
        constructor(options: Record<string, unknown>) {
            this.options = options;
            MockServer.instances.push(this);
        }
        addService(definition: Record<string, unknown>, implementation: Record<string, unknown>) {
            this.definition = definition;
            this.implementation = implementation;
        }
        bindAsync(address: string, credentials: unknown, cb: (err: Error | null, port: number) => void) {
            this.bound = { address, credentials };
            if (this.bindError) cb(this.bindError, 0);
            else cb(null, Number(address.split(':')[1]));
        }
    }
    return {
        ...actual,
        Server: MockServer,
        ServerCredentials: { createInsecure: () => 'insecure-credentials' },
    };
});

const mockHandleInboundA2a = jest.fn();
jest.mock('@/app-layer/usecases/a2a-inbound', () => ({
    handleInboundA2a: (...args: unknown[]) => mockHandleInboundA2a(...args),
}));

const mockLogError = jest.fn();
jest.mock('@/lib/observability/logger', () => ({
    logger: {
        error: (...args: unknown[]) => mockLogError(...args),
        warn: jest.fn(),
        info: jest.fn(),
        debug: jest.fn(),
    },
}));

import * as grpc from '@grpc/grpc-js';

import { bindA2aGrpcServer, createA2aGrpcServer } from '@/lib/agentic/a2a/grpc-server';
import { GRPC_CODE } from '@/lib/agentic/a2a/grpc-binding';
import { a2aGrpcMethods, decodeGrpcStatusDetails } from '@/lib/agentic/a2a/grpc-codec';
import { A2A_MAX_BODY_BYTES, A2A_MAX_RESPONSE_BYTES } from '@/lib/agentic/a2a/protocol';

interface RecorderServer {
    options: Record<string, unknown>;
    definition: Record<string, { path: string; responseStream: boolean; originalName: string; requestSerialize: (b: Buffer) => Buffer }>;
    implementation: Record<string, unknown>;
    bindError: Error | null;
    bound: { address: string; credentials: unknown } | null;
}

type UnaryFn = (call: FakeUnaryCall, cb: (err: Partial<grpc.StatusObject> | null, value?: Buffer) => void) => void;
type StreamFn = (call: FakeStreamCall) => void;

class FakeUnaryCall extends EventEmitter {
    constructor(public request: Buffer, public metadata: grpc.Metadata) {
        super();
    }
    getPeer() {
        return '192.0.2.1:50000';
    }
}

class FakeStreamCall extends EventEmitter {
    written: Buffer[] = [];
    ended = 0;
    constructor(public request: Buffer, public metadata: grpc.Metadata) {
        super();
    }
    getPeer() {
        return '192.0.2.1:50000';
    }
    write(b: Buffer) {
        this.written.push(b);
        return true;
    }
    end() {
        this.ended += 1;
    }
}

const method = (name: string) => {
    const found = a2aGrpcMethods().find((m) => m.name === name);
    if (!found) throw new Error(`no ${name}`);
    return found;
};

function server(): RecorderServer {
    return createA2aGrpcServer() as unknown as RecorderServer;
}

function unary(name: string): UnaryFn {
    return server().implementation[name] as UnaryFn;
}

function streaming(name: string): StreamFn {
    return server().implementation[name] as StreamFn;
}

function metadataOf(entries: Record<string, string | string[]>): grpc.Metadata {
    const md = new grpc.Metadata();
    for (const [k, v] of Object.entries(entries)) {
        for (const value of Array.isArray(v) ? v : [v]) md.add(k, value);
    }
    return md;
}

function callUnary(name: string, request: Buffer, md = metadataOf({})) {
    const call = new FakeUnaryCall(request, md);
    return new Promise<{ err: Partial<grpc.StatusObject> | null; value?: Buffer; call: FakeUnaryCall }>((resolve) => {
        unary(name)(call, (err, value) => resolve({ err, value, call }));
    });
}

function settled(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

function statusOf(err: Partial<grpc.StatusObject> | null) {
    const bin = err?.metadata?.get('grpc-status-details-bin')[0];
    return {
        code: err?.code,
        details: err?.details,
        status: bin instanceof Buffer ? decodeGrpcStatusDetails(bin) : undefined,
    };
}

const TASK = { id: 'run-1', contextId: 'ctx-1', status: { state: 'TASK_STATE_COMPLETED' } };
const getTask = (tenant = 'acme') => method('GetTask').encodeRequest({ tenant, id: 'run-1' });
const subscribe = () => method('SubscribeToTask').encodeRequest({ tenant: 'acme', id: 'run-1' });

function answer(over: Partial<{ status: number; body: string; outcome: string; stream: ReadableStream<Uint8Array> }> = {}) {
    return { status: 200, body: JSON.stringify({ jsonrpc: '2.0', id: 'x', result: TASK }), headers: {}, outcome: 'ANSWERED', ...over };
}

function sse(chunks: string[], onCancel?: () => void): ReadableStream<Uint8Array> {
    const enc = new TextEncoder();
    let i = 0;
    return new ReadableStream<Uint8Array>({
        pull(controller) {
            if (i < chunks.length) controller.enqueue(enc.encode(chunks[i++]));
            else controller.close();
        },
        cancel() {
            onCancel?.();
        },
    });
}

const event = (result: unknown) => `data: ${JSON.stringify({ jsonrpc: '2.0', id: 'x', result })}\n\n`;

beforeEach(() => {
    mockHandleInboundA2a.mockReset();
    mockLogError.mockReset();
});

describe('the server it builds', () => {
    it('carries the A2A caps and keep-alive, and one handler per RPC with its path and stream kind', () => {
        const s = server();
        expect(s.options).toEqual({
            'grpc.max_receive_message_length': A2A_MAX_BODY_BYTES,
            'grpc.max_send_message_length': A2A_MAX_RESPONSE_BYTES,
            'grpc.keepalive_time_ms': 30_000,
            'grpc.keepalive_timeout_ms': 10_000,
        });
        const names = a2aGrpcMethods().map((m) => m.name);
        expect(Object.keys(s.definition)).toEqual(names);
        expect(s.definition.GetTask).toMatchObject({ path: '/lf.a2a.v1.A2AService/GetTask', responseStream: false, originalName: 'GetTask' });
        expect(s.definition.SubscribeToTask.responseStream).toBe(true);
        const bytes = Buffer.from([1, 2, 3]);
        expect(s.definition.GetTask.requestSerialize(bytes)).toBe(bytes);
    });

    it('binds on every interface, plaintext, and resolves the bound port', async () => {
        const s = server();
        await expect(bindA2aGrpcServer(s as unknown as grpc.Server, 50123)).resolves.toBe(50123);
        expect(s.bound).toEqual({ address: '0.0.0.0:50123', credentials: 'insecure-credentials' });
    });

    it('rejects with the bind error', async () => {
        const s = server();
        s.bindError = new Error('address in use');
        await expect(bindA2aGrpcServer(s as unknown as grpc.Server, 50124)).rejects.toThrow('address in use');
    });
});

describe('a unary call', () => {
    it('sends the core one result, encoded as the response message', async () => {
        mockHandleInboundA2a.mockResolvedValue(answer());
        const { err, value } = await callUnary(
            'GetTask',
            getTask(),
            metadataOf({ authorization: 'Bearer t', 'a2a-version': '1.0', 'x-request-id': 'req-7' }),
        );
        expect(err).toBeNull();
        expect(method('GetTask').decodeResponse(value as Buffer)).toEqual(TASK);
        const req = mockHandleInboundA2a.mock.calls[0][0];
        expect(req).toMatchObject({
            tenantSlug: 'acme',
            authorization: 'Bearer t',
            receiptHeader: null,
            protocolVersion: '1.0',
            requestId: 'req-7',
            binding: 'GRPC',
        });
        expect(JSON.parse(req.body)).toMatchObject({ method: 'GetTask', params: { tenant: 'acme', id: 'run-1' } });
    });

    it('reads absent metadata as version 1.0, no credential and a fresh request id; a repeated value counts as absent', async () => {
        mockHandleInboundA2a.mockResolvedValue(answer());
        await callUnary('GetTask', getTask(), metadataOf({ authorization: ['Bearer a', 'Bearer b'], 'a2a-version': '0.3' }));
        const req = mockHandleInboundA2a.mock.calls[0][0];
        expect(req.authorization).toBeNull();
        expect(req.protocolVersion).toBe('0.3');
        expect(req.requestId).toMatch(/^[0-9a-f-]{36}$/);

        await callUnary('GetTask', getTask());
        expect(mockHandleInboundA2a.mock.calls[1][0].protocolVersion).toBe('1.0');
    });

    it('refuses bytes that do not decode INVALID_ARGUMENT without asking the core', async () => {
        const { err } = await callUnary('GetTask', Buffer.from([0xff, 0xff, 0xff]));
        expect(statusOf(err)).toMatchObject({ code: GRPC_CODE.INVALID_ARGUMENT, details: 'Refused.' });
        expect(mockHandleInboundA2a).not.toHaveBeenCalled();
    });

    it('refuses a malformed tenant INVALID_ARGUMENT without asking the core', async () => {
        const { err } = await callUnary('GetTask', getTask('Not A Slug'));
        expect(err?.code).toBe(GRPC_CODE.INVALID_ARGUMENT);
        expect(mockHandleInboundA2a).not.toHaveBeenCalled();
    });

    it('refuses a body over the A2A cap RESOURCE_EXHAUSTED without asking the core', async () => {
        const big = method('GetTask').encodeRequest({ tenant: 'acme', id: 'x'.repeat(A2A_MAX_BODY_BYTES) });
        const { err } = await callUnary('GetTask', big);
        expect(err?.code).toBe(GRPC_CODE.RESOURCE_EXHAUSTED);
        expect(mockHandleInboundA2a).not.toHaveBeenCalled();
    });

    it('passes the core\'s refusal on with its status and ErrorInfo reason', async () => {
        mockHandleInboundA2a.mockResolvedValue(answer({ status: 404, body: '{}', outcome: 'TASK_NOT_FOUND' }));
        const { err } = await callUnary('GetTask', getTask());
        expect(statusOf(err)).toMatchObject({
            code: GRPC_CODE.NOT_FOUND,
            status: { code: GRPC_CODE.NOT_FOUND, details: [{ reason: 'TASK_NOT_FOUND' }] },
        });
    });

    it('turns a 200 that carries no result into INTERNAL', async () => {
        mockHandleInboundA2a.mockResolvedValue(answer({ body: JSON.stringify({ jsonrpc: '2.0', id: 'x' }) }));
        const { err } = await callUnary('GetTask', getTask());
        expect(err?.code).toBe(GRPC_CODE.INTERNAL);
    });

    it('cancels a stream the core opened for a unary method and sends INTERNAL', async () => {
        const cancelled = jest.fn();
        mockHandleInboundA2a.mockResolvedValue(answer({ body: '', outcome: 'STREAMING', stream: sse([event(TASK)], cancelled) }));
        const { err, value } = await callUnary('GetTask', getTask());
        expect(err?.code).toBe(GRPC_CODE.INTERNAL);
        expect(value).toBeUndefined();
        await settled();
        expect(cancelled).toHaveBeenCalled();
    });

    it('logs and sends INTERNAL when the result does not encode as the response message', async () => {
        mockHandleInboundA2a.mockResolvedValue(
            answer({ body: JSON.stringify({ jsonrpc: '2.0', id: 'x', result: { notAField: true } }) }),
        );
        const { err } = await callUnary('GetTask', getTask());
        expect(err?.code).toBe(GRPC_CODE.INTERNAL);
        expect(mockLogError).toHaveBeenCalledWith(
            'a2a grpc answer did not encode',
            expect.objectContaining({ component: 'a2a-grpc', method: 'GetTask', error: expect.any(String) }),
        );
    });

    it('logs the failure and sends INTERNAL when the core throws, an Error or anything else', async () => {
        mockHandleInboundA2a.mockRejectedValueOnce(new Error('db down'));
        const first = await callUnary('GetTask', getTask());
        expect(first.err?.code).toBe(GRPC_CODE.INTERNAL);
        expect(mockLogError).toHaveBeenLastCalledWith('a2a grpc call failed', {
            component: 'a2a-grpc',
            method: 'GetTask',
            error: 'db down',
        });

        mockHandleInboundA2a.mockRejectedValueOnce('plain string');
        const second = await callUnary('GetTask', getTask());
        expect(second.err?.code).toBe(GRPC_CODE.INTERNAL);
        expect(mockLogError).toHaveBeenLastCalledWith('a2a grpc call failed', expect.objectContaining({ error: 'plain string' }));
    });

    it('aborts the signal it handed the core when the caller cancels', async () => {
        let seen: AbortSignal | undefined;
        mockHandleInboundA2a.mockImplementation(async (req: { signal: AbortSignal }) => {
            seen = req.signal;
            return answer();
        });
        const { call } = await callUnary('GetTask', getTask());
        expect(seen?.aborted).toBe(false);
        call.emit('cancelled');
        expect(seen?.aborted).toBe(true);
    });
});

describe('a server-streaming call', () => {
    function run(name: string, request: Buffer) {
        const call = new FakeStreamCall(request, metadataOf({}));
        const errors: Partial<grpc.StatusObject>[] = [];
        call.on('error', (e: Partial<grpc.StatusObject>) => errors.push(e));
        streaming(name)(call);
        return { call, errors };
    }

    it('writes each streamed result, skips keep-alives, and ends', async () => {
        const second = { statusUpdate: { taskId: 'run-1', contextId: 'ctx-1', status: { state: 'TASK_STATE_WORKING' } } };
        mockHandleInboundA2a.mockResolvedValue(
            answer({ body: '', outcome: 'STREAMING', stream: sse([event({ task: TASK }), ': keep-alive\n\n', event(second)]) }),
        );
        const { call, errors } = run('SubscribeToTask', subscribe());
        await settled();
        await settled();
        expect(errors).toEqual([]);
        expect(call.written.map((b) => method('SubscribeToTask').decodeResponse(b))).toEqual([{ task: TASK }, second]);
        expect(call.ended).toBe(1);
    });

    it('sends a whole answer as one event of the stream', async () => {
        mockHandleInboundA2a.mockResolvedValue(answer({ body: JSON.stringify({ jsonrpc: '2.0', id: 'x', result: { task: TASK } }) }));
        const { call } = run('SubscribeToTask', subscribe());
        await settled();
        expect(call.written.map((b) => method('SubscribeToTask').decodeResponse(b))).toEqual([{ task: TASK }]);
        expect(call.ended).toBe(1);
    });

    it('emits the core\'s refusal as the call\'s error and writes nothing', async () => {
        mockHandleInboundA2a.mockResolvedValue(answer({ status: 401, body: '{}', outcome: 'BAD_CREDENTIAL' }));
        const { call, errors } = run('SubscribeToTask', subscribe());
        await settled();
        expect(errors.map((e) => e.code)).toEqual([GRPC_CODE.UNAUTHENTICATED]);
        expect(call.written).toEqual([]);
        expect(call.ended).toBe(0);
    });

    it('emits a shape refusal without asking the core', async () => {
        const { errors } = run('SubscribeToTask', Buffer.from([0xff, 0xff]));
        await settled();
        expect(errors.map((e) => e.code)).toEqual([GRPC_CODE.INVALID_ARGUMENT]);
        expect(mockHandleInboundA2a).not.toHaveBeenCalled();
    });

    function cancellingOnFirstWrite() {
        const call = new FakeStreamCall(subscribe(), metadataOf({}));
        const errors: unknown[] = [];
        call.on('error', (e) => errors.push(e));
        const write = call.write.bind(call);
        call.write = (b: Buffer) => {
            const ok = write(b);
            if (call.written.length === 1) call.emit('cancelled');
            return ok;
        };
        return { call, errors };
    }

    it('stops writing, and never ends, once the caller cancels mid-stream', async () => {
        const { call, errors } = cancellingOnFirstWrite();
        mockHandleInboundA2a.mockResolvedValue(
            answer({ body: '', outcome: 'STREAMING', stream: sse([event({ task: TASK }), event({ task: TASK })]) }),
        );
        streaming('SubscribeToTask')(call);
        await settled();
        await settled();
        expect(call.written).toHaveLength(1);
        expect(call.ended).toBe(0);
        expect(errors).toEqual([]);
    });

    it('does not end a stream the caller cancelled after its last event', async () => {
        const { call, errors } = cancellingOnFirstWrite();
        mockHandleInboundA2a.mockResolvedValue(
            answer({ body: '', outcome: 'STREAMING', stream: sse([event({ task: TASK })]) }),
        );
        streaming('SubscribeToTask')(call);
        await settled();
        await settled();
        expect(call.written).toHaveLength(1);
        expect(call.ended).toBe(0);
        expect(errors).toEqual([]);
    });

    it('logs a result that does not encode and emits INTERNAL', async () => {
        mockHandleInboundA2a.mockResolvedValue(
            answer({ body: '', outcome: 'STREAMING', stream: sse([event({ notAField: 1 })]) }),
        );
        const { errors } = run('SubscribeToTask', subscribe());
        await settled();
        await settled();
        expect(errors.map((e) => (e as Partial<grpc.StatusObject>).code)).toEqual([GRPC_CODE.INTERNAL]);
        expect(mockLogError).toHaveBeenCalledWith(
            'a2a grpc stream failed',
            expect.objectContaining({ component: 'a2a-grpc', method: 'SubscribeToTask' }),
        );
    });

    it('logs a failure after the caller cancelled but emits nothing', async () => {
        const call = new FakeStreamCall(subscribe(), metadataOf({}));
        const errors: unknown[] = [];
        call.on('error', (e) => errors.push(e));
        mockHandleInboundA2a.mockImplementation(async () => {
            call.emit('cancelled');
            throw 'gone';
        });
        streaming('SubscribeToTask')(call);
        await settled();
        expect(mockLogError).toHaveBeenCalledWith('a2a grpc stream failed', expect.objectContaining({ error: 'gone' }));
        expect(errors).toEqual([]);
    });
});
