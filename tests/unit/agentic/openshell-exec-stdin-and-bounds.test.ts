/**
 * The exec call's stdin, its gateway-side timeout, and its bounded output.
 *
 * Agent code execution stages a program and its inputs on stdin and reads the
 * program's output back, so three things the collector never needed were added
 * to `SandboxTransport.execSandbox` (`docs/agent-code-execution-design.md`,
 * Step 1). Each is held here the way it can fail:
 *
 *   - ON THE WIRE, against a real gRPC server built from the VENDORED contract:
 *     a misnamed field (`stdin` is `bytes`, `execution_timeout` is a
 *     `google.protobuf.Duration`) is dropped by protobufjs without a word, so
 *     only a server decoding the request can show it arrived;
 *   - AS ABSENCE, for the collector: a caller that passes neither sends exactly
 *     the request it sent before the fields existed;
 *   - AS A BOUND: bytes past the output limit are dropped as they arrive, the
 *     exit code still comes back, and the result says the output was cut.
 *
 * @module unit/agentic/openshell-exec-stdin-and-bounds
 */
import * as path from 'node:path';

import {
    PROTO_DIR,
    PROTO_ENTRY,
    durationOf,
    grpcSandboxTransport,
    type ExecStreamLike,
    type GrpcClientLike,
} from '@/lib/agentic/openshell/grpc-transport';
import { MAX_EXEC_STDIN_BYTES, MAX_EXEC_TIMEOUT_MS } from '@/lib/agentic/openshell/transport';

/* eslint-disable @typescript-eslint/no-explicit-any */
const grpc = require('@grpc/grpc-js');
const loader = require('@grpc/proto-loader');

function loadContract() {
    const def = loader.loadSync(PROTO_ENTRY, {
        includeDirs: [path.resolve(process.cwd(), PROTO_DIR)],
        keepCase: true,
        longs: String,
        enums: String,
        defaults: true,
        oneofs: true,
    });
    return grpc.loadPackageDefinition(def);
}

async function withRealServer(
    handlers: Record<string, (call: any, cb?: any) => void>,
    body: (client: GrpcClientLike) => Promise<void>,
): Promise<void> {
    const pkg = loadContract();
    const server = new grpc.Server();
    server.addService(pkg.openshell.v1.OpenShell.service, handlers);
    const port: number = await new Promise((resolve, reject) =>
        server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (e: Error | null, p: number) =>
            e ? reject(e) : resolve(p),
        ),
    );
    const client = new pkg.openshell.v1.OpenShell(`127.0.0.1:${port}`, grpc.credentials.createInsecure()) as GrpcClientLike;
    try {
        await body(client);
    } finally {
        client.close?.();
        await new Promise<void>((r) => server.tryShutdown(() => r()));
    }
}

const transportFor = (client: GrpcClientLike) =>
    grpcSandboxTransport({
        endpoint: 'u',
        caCertPath: 'u',
        clientCertPath: 'u',
        clientKeyPath: 'u',
        workspace: 'default',
        policy: {},
        clientForTests: client,
    });

function stubStream(script: (s: { data: (c: unknown) => void; end: () => void }) => void): ExecStreamLike {
    const handlers: Record<string, ((a?: unknown) => void)[]> = { data: [], end: [], error: [] };
    const stream: ExecStreamLike = {
        on(event: string, cb: (a?: any) => void) {
            handlers[event].push(cb);
            return stream;
        },
        cancel: () => undefined,
    } as ExecStreamLike;
    setImmediate(() =>
        script({
            data: (c) => handlers.data.forEach((h) => h(c)),
            end: () => handlers.end.forEach((h) => h()),
        }),
    );
    return stream;
}

function capturing(onRequest: (req: any) => void, script: Parameters<typeof stubStream>[0]): GrpcClientLike {
    const unexpected = () => {
        throw new Error('not expected in this case');
    };
    return {
        CreateSandbox: unexpected,
        GetSandbox: unexpected,
        DeleteSandbox: unexpected,
        AttachSandboxProvider: unexpected,
        GetSandboxProviderStatus: unexpected,
        ExecSandbox: (req: unknown) => {
            onRequest(req);
            return stubStream(script);
        },
    } as GrpcClientLike;
}

const exitZero: Parameters<typeof stubStream>[0] = (s) => {
    s.data({ exit: { exit_code: 0 } });
    s.end();
};

describe('stdin and the execution timeout reach the gateway as the contract spells them', () => {
    it('a real server built from the vendored proto decodes the stdin bytes and the Duration', async () => {
        const seen: any[] = [];
        // Every byte value, so an encoding that treats stdin as text fails.
        const stdin = Uint8Array.from({ length: 512 }, (_, i) => i % 256);
        await withRealServer(
            {
                ExecSandbox: (call: any) => {
                    seen.push(call.request);
                    call.write({ exit: { exit_code: 0 } });
                    call.end();
                },
            },
            async (client) => {
                await transportFor(client).execSandbox({
                    sandboxName: 'sbx-code',
                    file: '/usr/local/bin/code-runner',
                    args: ['run'],
                    stdin,
                    executionTimeoutMs: 60_500,
                    signal: new AbortController().signal,
                });
            },
        );
        expect(Buffer.from(seen[0].stdin).equals(Buffer.from(stdin))).toBe(true);
        // `longs: String` on the server's loader reads int64 seconds back as text.
        expect({ seconds: String(seen[0].execution_timeout.seconds), nanos: seen[0].execution_timeout.nanos }).toEqual({
            seconds: '60',
            nanos: 500_000_000,
        });
        expect(seen[0].command).toEqual(['/usr/local/bin/code-runner', 'run']);
    });

    it('converts milliseconds to a Duration without losing the remainder', () => {
        expect(durationOf(1)).toEqual({ seconds: 0, nanos: 1_000_000 });
        expect(durationOf(60_000)).toEqual({ seconds: 60, nanos: 0 });
        expect(durationOf(1_999)).toEqual({ seconds: 1, nanos: 999_000_000 });
    });
});

describe('a caller that passes neither sends the request it always sent', () => {
    it('the collector shape: no stdin key, no execution_timeout key', async () => {
        /*
            Absence, not emptiness. An empty `stdin` and an absent one are the
            same proto3 bytes, but a key set to `undefined` or `{}` is a change
            nobody reviewed in the request every collection makes, and a
            `Duration` of zero might be read as "time out at once" rather than
            "no timeout". So the keys are held to the exact old set.
        */
        let req: any;
        await transportFor(capturing((r) => (req = r), exitZero)).execSandbox({
            sandboxName: 'sbx-collector',
            file: 'powerpipe',
            args: ['benchmark', 'run'],
            env: { NODE_ENV: 'test' },
            signal: new AbortController().signal,
        });
        expect(Object.keys(req).sort()).toEqual(['command', 'environment', 'sandbox', 'workspace_scope']);
    });

    it('and its output is never cut, however long', async () => {
        const big = 'z'.repeat(256 * 1024);
        const res = await transportFor(
            capturing(
                () => undefined,
                (s) => {
                    s.data({ stdout: { data: Buffer.from(big) } });
                    s.data({ exit: { exit_code: 0 } });
                    s.end();
                },
            ),
        ).execSandbox({ sandboxName: 's', file: 'x', args: [], signal: new AbortController().signal });
        expect(res.stdout.length).toBe(big.length);
        expect({ out: res.stdoutTruncated, err: res.stderrTruncated }).toEqual({ out: false, err: false });
    });
});

describe('the output limit cuts each stream as it arrives and says so', () => {
    it('an over-cap stdout is CUT and FLAGGED, never held whole, and the exit code still arrives', async () => {
        /*
            Step 1's "done when", at the transport. A program that prints 6 MiB
            in 64 KiB chunks against a 64 KiB limit: what is kept is exactly the
            limit, the flag is set, and the run is still a run — exit code 3,
            not an incomplete stream, because the rest was drained rather than
            cancelled.

            "Never held whole" is observed, not inferred: every byte the
            transport keeps passes through its decoder, so the decoder's input
            is counted. Accumulating the stream and slicing at the end would
            feed it all 6 MiB; a cut as the bytes arrive feeds it the limit.
        */
        const LIMIT = 64 * 1024;
        const CHUNKS = 96;
        let delivered = 0;
        let decoded = 0;
        const realDecode = TextDecoder.prototype.decode;
        const spy = jest.spyOn(TextDecoder.prototype, 'decode').mockImplementation(function (
            this: TextDecoder,
            input?: AllowSharedBufferSource,
            options?: TextDecodeOptions,
        ) {
            if (input !== undefined) decoded += (input as ArrayBufferView).byteLength;
            return realDecode.call(this, input, options);
        });
        const res = await transportFor(
            capturing(
                () => undefined,
                (s) => {
                    for (let i = 0; i < CHUNKS; i++) {
                        s.data({ stdout: { data: Buffer.alloc(LIMIT, 0x41 + (i % 26)) } });
                        delivered += LIMIT;
                    }
                    s.data({ stderr: { data: Buffer.from('short') } });
                    s.data({ exit: { exit_code: 3 } });
                    s.end();
                },
            ),
        ).execSandbox({
            sandboxName: 'sbx-loud',
            file: 'x',
            args: [],
            outputLimitBytes: LIMIT,
            signal: new AbortController().signal,
        });
        spy.mockRestore();
        expect(delivered).toBe(CHUNKS * LIMIT);
        expect({
            // stdout's kept bytes plus stderr's five.
            decoded,
            kept: Buffer.byteLength(res.stdout, 'utf8'),
            onlyTheFirstChunk: /^A+$/.test(res.stdout),
            stdoutTruncated: res.stdoutTruncated,
            stderr: res.stderr,
            stderrTruncated: res.stderrTruncated,
            exitCode: res.exitCode,
        }).toEqual({
            decoded: LIMIT + 5,
            kept: LIMIT,
            onlyTheFirstChunk: true,
            stdoutTruncated: true,
            stderr: 'short',
            stderrTruncated: false,
            exitCode: 3,
        });
    });

    it('output exactly at the limit is not flagged: a cut means a byte was dropped', async () => {
        const res = await transportFor(
            capturing(
                () => undefined,
                (s) => {
                    s.data({ stdout: { data: Buffer.from('abcd') } });
                    s.data({ exit: { exit_code: 0 } });
                    s.end();
                },
            ),
        ).execSandbox({ sandboxName: 's', file: 'x', args: [], outputLimitBytes: 4, signal: new AbortController().signal });
        expect({ stdout: res.stdout, cut: res.stdoutTruncated }).toEqual({ stdout: 'abcd', cut: false });
    });

    it('a cut inside a multi-byte character leaves one replacement character, never a broken string', async () => {
        const res = await transportFor(
            capturing(
                () => undefined,
                (s) => {
                    s.data({ stdout: { data: Buffer.from('ab東', 'utf8') } });
                    s.data({ exit: { exit_code: 0 } });
                    s.end();
                },
            ),
        ).execSandbox({ sandboxName: 's', file: 'x', args: [], outputLimitBytes: 3, signal: new AbortController().signal });
        expect({ stdout: res.stdout, cut: res.stdoutTruncated }).toEqual({ stdout: 'ab\uFFFD', cut: true });
    });
});

describe('out-of-range inputs are refused before anything is sent', () => {
    const neverCalled = (): GrpcClientLike =>
        capturing(
            () => {
                throw new Error('the request must not be sent');
            },
            exitZero,
        );

    it.each([
        ['a stdin one byte over the limit', { stdin: new Uint8Array(MAX_EXEC_STDIN_BYTES + 1) }],
        ['a zero timeout', { executionTimeoutMs: 0 }],
        ['a fractional timeout', { executionTimeoutMs: 1.5 }],
        ['a timeout past the ceiling', { executionTimeoutMs: MAX_EXEC_TIMEOUT_MS + 1 }],
        ['a negative output limit', { outputLimitBytes: -1 }],
    ])('%s', async (_label, extra) => {
        await expect(
            transportFor(neverCalled()).execSandbox({
                sandboxName: 's',
                file: 'x',
                args: [],
                signal: new AbortController().signal,
                ...extra,
            }),
        ).rejects.toThrow(RangeError);
    });

    it('a stdin exactly at the limit is sent', async () => {
        let req: any;
        await transportFor(capturing((r) => (req = r), exitZero)).execSandbox({
            sandboxName: 's',
            file: 'x',
            args: [],
            stdin: new Uint8Array(MAX_EXEC_STDIN_BYTES),
            signal: new AbortController().signal,
        });
        expect(req.stdin.byteLength).toBe(MAX_EXEC_STDIN_BYTES);
    });
});
