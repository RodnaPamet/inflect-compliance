/**
 * The gRPC sandbox transport when the gateway answers with LESS than the
 * contract promises: an empty response to a create, delete, attach or status
 * call, an exec event carrying nothing, an exit with no code, a stream with no
 * cancel. Each is read conservatively, never as a success it does not show.
 */
import {
    grpcSandboxTransport,
    type ExecStreamLike,
    type GrpcClientLike,
} from '@/lib/agentic/openshell/grpc-transport';
import { ProviderNotReadyError, SandboxUnreachableError } from '@/lib/agentic/openshell/transport';

type Cb = (err: (Error & { code?: number }) | null, value?: unknown) => void;
type Unary = (req: unknown, opts: unknown, cb: Cb) => void;

const notExpected: Unary = () => {
    throw new Error('not expected in this case');
};

function client(over: Partial<GrpcClientLike>): GrpcClientLike {
    return {
        CreateSandbox: notExpected,
        GetSandbox: notExpected,
        DeleteSandbox: notExpected,
        AttachSandboxProvider: notExpected,
        GetSandboxProviderStatus: notExpected,
        ExecSandbox: () => {
            throw new Error('not expected in this case');
        },
        ...over,
    };
}

const transport = (c: GrpcClientLike) =>
    grpcSandboxTransport({
        endpoint: 'gateway.example.test:17670',
        caCertPath: 'unused',
        clientCertPath: 'unused',
        clientKeyPath: 'unused',
        workspace: 'default',
        policy: { network_policies: [] },
        clientForTests: c,
    });

/** A stream that replays `chunks` then ends, on the next tick. */
function scriptedStream(chunks: unknown[], opts: { withCancel: boolean }): ExecStreamLike & { cancelled: boolean } {
    const data: Array<(c: unknown) => void> = [];
    const end: Array<() => void> = [];
    const stream = {
        cancelled: false,
        on(event: string, cb: (a?: unknown) => void) {
            if (event === 'data') data.push(cb);
            if (event === 'end') end.push(cb as () => void);
            return stream;
        },
        ...(opts.withCancel
            ? {
                cancel() {
                    stream.cancelled = true;
                },
            }
            : {}),
    };
    setImmediate(() => {
        for (const c of chunks) data.forEach((h) => h(c));
        end.forEach((h) => h());
    });
    return stream as unknown as ExecStreamLike & { cancelled: boolean };
}

const answer = (value: unknown): Unary => (_r, _o, cb) => cb(null, value);

describe('createSandbox with a thin answer', () => {
    it('refuses an empty response and a response with no sandbox as "no id"', async () => {
        for (const value of [undefined, {}]) {
            const err = await transport(client({ CreateSandbox: answer(value) })).createSandbox({}).catch((e: unknown) => e);
            expect(err).toBeInstanceOf(SandboxUnreachableError);
            expect((err as Error).message).toBe('the OpenShell gateway is not reachable: the gateway created a sandbox but returned no id');
        }
    });

    it('reads an absent status or phase as SANDBOX_PHASE_UNSPECIFIED, and a present phase verbatim', async () => {
        const meta = { metadata: { id: 'sbx-1', name: 'quiet-heron' } };
        const phases = await Promise.all(
            [meta, { ...meta, status: {} }, { ...meta, status: { phase: 'SANDBOX_PHASE_READY' } }].map(
                async (sandbox) => (await transport(client({ CreateSandbox: answer({ sandbox }) })).createSandbox({})).phase,
            ),
        );
        expect(phases).toEqual(['SANDBOX_PHASE_UNSPECIFIED', 'SANDBOX_PHASE_UNSPECIFIED', 'SANDBOX_PHASE_READY']);
    });
});

describe('execSandbox events', () => {
    it('ignores an event carrying no stream, and reads an exit with no code as 0', async () => {
        const stream = scriptedStream([{}, { stdout: { data: 'ok' } }, { exit: {} }], { withCancel: true });
        const res = await transport(client({ ExecSandbox: () => stream })).execSandbox({
            sandboxName: 'sbx-2',
            file: '/bin/true',
            args: [],
            signal: new AbortController().signal,
        });
        expect(res).toMatchObject({ exited: true, exitCode: 0, stdout: 'ok', stderr: '' });
    });

    it('bounds string chunks by their UTF-8 bytes when a limit is set', async () => {
        const stream = scriptedStream([{ stdout: { data: 'abcdef' } }, { stderr: { data: 'xy' } }, { exit: { exit_code: 3 } }], {
            withCancel: true,
        });
        const res = await transport(client({ ExecSandbox: () => stream })).execSandbox({
            sandboxName: 'sbx-3',
            file: 'x',
            args: [],
            outputLimitBytes: 4,
            signal: new AbortController().signal,
        });
        expect(res).toMatchObject({ exitCode: 3, stdout: 'abcd', stdoutTruncated: true, stderr: 'xy', stderrTruncated: false });
    });

    it('survives an already-aborted signal on a stream that offers no cancel', async () => {
        const stream = scriptedStream([{ exit: { exit_code: 1 } }], { withCancel: false });
        const ac = new AbortController();
        ac.abort();
        const res = await transport(client({ ExecSandbox: () => stream })).execSandbox({
            sandboxName: 'sbx-4',
            file: 'x',
            args: [],
            signal: ac.signal,
        });
        expect(res.exitCode).toBe(1);
    });
});

describe('delete and its wait', () => {
    it('reads an empty delete response as the unspecified outcome', async () => {
        const res = await transport(client({ DeleteSandbox: answer(undefined) })).deleteSandbox({ sandboxName: 'sbx-5' });
        expect(res).toEqual({ outcome: 'DELETION_OUTCOME_UNSPECIFIED' });
    });

    it('stops at once when the signal is already aborted, without asking the gateway', async () => {
        const get = jest.fn<void, Parameters<Unary>>();
        const ac = new AbortController();
        ac.abort();
        await expect(
            transport(client({ GetSandbox: get })).awaitDeleted({ sandboxName: 'sbx-6', signal: ac.signal }),
        ).rejects.toThrow('aborted while awaiting sandbox deletion');
        expect(get).not.toHaveBeenCalled();
    });

    it('passes on an error other than NOT_FOUND rather than treating it as deleted', async () => {
        const failing: Unary = (_r, _o, cb) => cb(Object.assign(new Error('permission denied'), { code: 7 }));
        const err = await transport(client({ GetSandbox: failing }))
            .awaitDeleted({ sandboxName: 'sbx-7', signal: new AbortController().signal })
            .catch((e: unknown) => e);
        expect(err).not.toBeInstanceOf(SandboxUnreachableError);
        expect((err as Error).message).toContain('permission denied');
    });
});

describe('provider attach and readiness with an empty answer', () => {
    it('reads an empty attach response as not attached, with no receipt', async () => {
        const res = await transport(client({ AttachSandboxProvider: answer(undefined) })).attachProvider({
            sandboxName: 'sbx-8',
            providerName: 'github',
            signal: new AbortController().signal,
        });
        expect(res).toEqual({ attached: false, receiptId: null });
    });

    it('refuses an empty readiness response rather than waiting on it', async () => {
        const status = jest.fn<void, Parameters<Unary>>((_r, _o, cb) => cb(null, undefined));
        await expect(
            transport(client({ GetSandboxProviderStatus: status })).awaitProviderReady({
                sandboxName: 'sbx-9',
                providerName: 'github',
                receiptId: null,
                signal: new AbortController().signal,
            }),
        ).rejects.toThrow(ProviderNotReadyError);
        expect(status).toHaveBeenCalledTimes(1);
        expect(status.mock.calls[0][0]).toEqual({ workspace_scope: { workspace: 'default' }, sandbox: 'sbx-9', provider: 'github' });
    });
});

describe('construction without an injected client', () => {
    it('loads the contract once and still refuses a missing key on a second construction', () => {
        const build = () =>
            grpcSandboxTransport({
                endpoint: 'gateway.example.test:17670',
                caCertPath: '/nonexistent/ca.crt',
                clientCertPath: '/nonexistent/tls.crt',
                clientKeyPath: '/nonexistent/tls.key',
                workspace: 'default',
                policy: { network_policies: [] },
            });
        expect(build).toThrow(SandboxUnreachableError);
        expect(build).toThrow(SandboxUnreachableError);
    });
});
