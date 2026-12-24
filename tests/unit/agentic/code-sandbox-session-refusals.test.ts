/**
 * A run's code sandbox session, over a fake gateway transport and mocked lease
 * reads: every refusal it names (lost run, failed create, lease not opened,
 * an earlier sandbox it cannot remove, a closed session), how close() counts
 * what it removed, and how a deletion that is not confirmed is reported.
 */
const mockHolds = jest.fn<Promise<boolean>, [unknown, unknown, string]>();
const mockReadLease = jest.fn<Promise<{ sandboxId: string; sandboxName: string; openedAt: Date } | null>, [unknown, string]>();
const mockOpenLease = jest.fn<Promise<void>, [unknown, unknown]>();
const mockCloseLease = jest.fn<Promise<{ closed: boolean }>, [unknown, unknown]>();
const mockRunInTenant = jest.fn((_ctx: unknown, fn: (db: unknown) => unknown) => fn({}));
const mockWarn = jest.fn();
const mockError = jest.fn();

jest.mock('@/lib/db/rls-middleware', () => ({
    runInTenantContext: (c: unknown, fn: (db: unknown) => unknown) => mockRunInTenant(c, fn),
    withRlsTripwireExtension: <T,>(client: T): T => client,
}));
jest.mock('@/lib/agentic/run-lease', () => ({
    holdsRunLeaseInTx: (db: unknown, c: unknown, runId: string) => mockHolds(db, c, runId),
}));
jest.mock('@/app-layer/integrations/openshell-sandbox-leases', () => ({
    readCodeSandboxLease: (db: unknown, runId: string) => mockReadLease(db, runId),
    openCodeSandboxLease: (db: unknown, input: unknown) => mockOpenLease(db, input),
    closeCodeSandboxLease: (db: unknown, input: unknown) => mockCloseLease(db, input),
}));
jest.mock('@/lib/observability/logger', () => ({
    ...jest.requireActual('@/lib/observability/logger'),
    logger: {
        info: jest.fn(),
        debug: jest.fn(),
        warn: (...a: unknown[]) => mockWarn(...a),
        error: (...a: unknown[]) => mockError(...a),
    },
}));

import { makeRequestContext } from '../../helpers/make-context';
import {
    CodeSandboxRefusedError,
    deleteAndConfirmAbsent,
    deleteCodeSandbox,
    openCodeSandboxSession,
    type CodeSandboxExecInput,
    type CodeSandboxLedger,
} from '@/lib/agentic/code-execution/session';
import { SandboxUnreachableError, type DeletionOutcome, type SandboxTransport } from '@/lib/agentic/openshell/transport';

const RUN = 'run-petar-1';
const ctx = () => makeRequestContext('OWNER', { tenantId: 'tenant-maria', userId: 'user-elena' });

interface FakeTransport extends SandboxTransport {
    createSandbox: jest.Mock;
    execSandbox: jest.Mock;
    deleteSandbox: jest.Mock;
    awaitDeleted: jest.Mock;
}

function fakeTransport(deleteOutcome: DeletionOutcome = 'DELETION_OUTCOME_COMPLETED'): FakeTransport {
    let n = 0;
    return {
        createSandbox: jest.fn(async () => {
            n += 1;
            return { id: `id-${n}`, name: `sandbox-${n}`, phase: 'SANDBOX_PHASE_READY' };
        }),
        execSandbox: jest.fn(async () => ({ exited: true, exitCode: 0, signal: null, stdout: 'ok' })),
        deleteSandbox: jest.fn(async () => ({ outcome: deleteOutcome })),
        awaitDeleted: jest.fn(async () => undefined),
        attachProvider: jest.fn(),
        awaitProviderReady: jest.fn(),
    } as unknown as FakeTransport;
}

function recordingLedger(): CodeSandboxLedger & { steps: Array<{ lifecycle: string; facts: Record<string, unknown> }> } {
    const steps: Array<{ lifecycle: string; facts: Record<string, unknown> }> = [];
    return {
        steps,
        record: async (lifecycle, facts) => {
            steps.push({ lifecycle, facts });
        },
    };
}

const EXEC: CodeSandboxExecInput = { file: 'python3', args: ['-c', 'print(1)'], signal: new AbortController().signal };

async function refusalOf(p: Promise<unknown>): Promise<CodeSandboxRefusedError> {
    try {
        await p;
    } catch (e) {
        if (e instanceof CodeSandboxRefusedError) return e;
        throw e;
    }
    throw new Error('expected a refusal');
}

beforeEach(() => {
    jest.clearAllMocks();
    mockRunInTenant.mockImplementation((_ctx: unknown, fn: (db: unknown) => unknown) => fn({}));
    mockHolds.mockResolvedValue(true);
    mockReadLease.mockResolvedValue(null);
    mockOpenLease.mockResolvedValue(undefined);
    mockCloseLease.mockResolvedValue({ closed: true });
});

describe('creating the sandbox', () => {
    it('refuses RUN_NOT_HELD and creates nothing when the worker no longer holds the run', async () => {
        mockHolds.mockResolvedValue(false);
        const transport = fakeTransport();
        const session = openCodeSandboxSession({ ctx: ctx(), runId: RUN, transport, ledger: recordingLedger() });

        const refusal = await refusalOf(session.exec(EXEC));

        expect(refusal.reason).toBe('RUN_NOT_HELD');
        expect(transport.createSandbox).not.toHaveBeenCalled();
    });

    it('refuses PREVIOUS_SANDBOX_NOT_DELETED when an earlier segment\'s sandbox cannot be removed', async () => {
        mockReadLease.mockResolvedValue({ sandboxId: 'old-id', sandboxName: 'old-sandbox', openedAt: new Date() });
        const transport = fakeTransport();
        transport.deleteSandbox.mockRejectedValue(new Error('gateway said no'));
        const ledger = recordingLedger();
        const session = openCodeSandboxSession({ ctx: ctx(), runId: RUN, transport, ledger });

        const refusal = await refusalOf(session.exec(EXEC));

        expect(refusal.reason).toBe('PREVIOUS_SANDBOX_NOT_DELETED');
        expect(refusal.message).toContain('old-sandbox');
        expect(transport.createSandbox).not.toHaveBeenCalled();
        expect(ledger.steps).toEqual([
            expect.objectContaining({ lifecycle: 'SANDBOX_DELETE_FAILED', facts: expect.objectContaining({ reason: 'SEGMENT_RETRIED' }) }),
        ]);
    });

    it('names a create the gateway answered and refused SANDBOX_CREATE_FAILED, and tells afterCreateFailed', async () => {
        const transport = fakeTransport();
        transport.createSandbox.mockRejectedValueOnce(new Error('image pull failed'));
        const afterCreateFailed = jest.fn(async () => {
            throw new Error('ignored');
        });
        const session = openCodeSandboxSession({
            ctx: ctx(), runId: RUN, transport, ledger: recordingLedger(), afterCreateFailed,
        });

        const refusal = await refusalOf(session.exec(EXEC));

        expect(refusal.reason).toBe('SANDBOX_CREATE_FAILED');
        expect(refusal.message).toBe('SANDBOX_CREATE_FAILED: image pull failed');
        expect(afterCreateFailed).toHaveBeenCalledTimes(1);
    });

    it('carries a create failure that is not an Error as its text', async () => {
        const transport = fakeTransport();
        transport.createSandbox.mockRejectedValueOnce('quota exhausted');
        const session = openCodeSandboxSession({ ctx: ctx(), runId: RUN, transport, ledger: recordingLedger() });

        const refusal = await refusalOf(session.exec(EXEC));

        expect(refusal.message).toBe('SANDBOX_CREATE_FAILED: quota exhausted');
    });

    it('refuses SANDBOX_UNREACHABLE when the gateway cannot be reached', async () => {
        const transport = fakeTransport();
        transport.createSandbox.mockRejectedValueOnce(new SandboxUnreachableError('connection refused'));
        const session = openCodeSandboxSession({ ctx: ctx(), runId: RUN, transport, ledger: recordingLedger() });

        expect((await refusalOf(session.exec(EXEC))).reason).toBe('SANDBOX_UNREACHABLE');
    });

    it('deletes the new sandbox and refuses RUN_NOT_HELD when the run is lost before its lease opens', async () => {
        mockHolds.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
        const transport = fakeTransport();
        const session = openCodeSandboxSession({ ctx: ctx(), runId: RUN, transport, ledger: recordingLedger() });

        const refusal = await refusalOf(session.exec(EXEC));

        expect(refusal.reason).toBe('RUN_NOT_HELD');
        expect(refusal.message).toContain('while creating its sandbox');
        expect(mockOpenLease).not.toHaveBeenCalled();
        expect(transport.deleteSandbox).toHaveBeenCalledWith({ sandboxName: 'sandbox-1' });
    });

    it('deletes the new sandbox and refuses SANDBOX_LEASE_NOT_OPENED when the lease write fails', async () => {
        mockOpenLease.mockRejectedValueOnce(new Error('unique violation'));
        const transport = fakeTransport();
        const session = openCodeSandboxSession({ ctx: ctx(), runId: RUN, transport, ledger: recordingLedger() });

        const refusal = await refusalOf(session.exec(EXEC));

        expect(refusal.reason).toBe('SANDBOX_LEASE_NOT_OPENED');
        expect(refusal.message).toContain('(unique violation)');
        expect(transport.deleteSandbox).toHaveBeenCalledWith({ sandboxName: 'sandbox-1' });
        expect(mockError).not.toHaveBeenCalled();
    });

    it('logs a leak when the unleased sandbox cannot be removed after a non-Error lease failure', async () => {
        mockOpenLease.mockRejectedValueOnce('connection reset');
        const transport = fakeTransport();
        transport.deleteSandbox.mockRejectedValue(new SandboxUnreachableError('down'));
        const session = openCodeSandboxSession({ ctx: ctx(), runId: RUN, transport, ledger: recordingLedger() });

        const refusal = await refusalOf(session.exec(EXEC));

        expect(refusal.message).toContain('(connection reset)');
        expect(mockError).toHaveBeenCalledWith(
            'code sandbox leaked with no lease: its deletion was not confirmed',
            expect.objectContaining({ sandboxName: 'sandbox-1', failure: 'SANDBOX_UNREACHABLE' }),
        );
    });

    it('removes a created sandbox the ledger could not name, and surfaces the ledger failure', async () => {
        const transport = fakeTransport();
        const ledgerFailure = new Error('ledger write failed');
        const record = jest.fn(async (lifecycle: string) => {
            if (lifecycle === 'SANDBOX_CREATED') throw ledgerFailure;
        });
        const session = openCodeSandboxSession({ ctx: ctx(), runId: RUN, transport, ledger: { record } });

        await expect(session.exec(EXEC)).rejects.toBe(ledgerFailure);
        expect(record).toHaveBeenLastCalledWith('SANDBOX_DELETED', expect.objectContaining({ reason: 'SESSION_SETUP_FAILED' }));
        expect(transport.execSandbox).not.toHaveBeenCalled();
    });

    it('creates one sandbox for two execs that arrive together, and stamps it with the given clock', async () => {
        const transport = fakeTransport();
        const session = openCodeSandboxSession({
            ctx: ctx(), runId: RUN, transport, ledger: recordingLedger(), now: () => 1_700_000_000_000,
        });

        await Promise.all([session.exec(EXEC), session.exec(EXEC)]);

        expect(transport.createSandbox).toHaveBeenCalledTimes(1);
        expect(transport.execSandbox).toHaveBeenCalledTimes(2);
        expect(transport.execSandbox.mock.calls.map((c: [{ sandboxName: string }]) => c[0].sandboxName)).toEqual(['sandbox-1', 'sandbox-1']);
        expect(session.current).toEqual({ sandboxId: 'id-1', sandboxName: 'sandbox-1', createdAtMs: 1_700_000_000_000 });
    });
});

describe('closing the session', () => {
    it('refuses every exec after close', async () => {
        const session = openCodeSandboxSession({ ctx: ctx(), runId: RUN, transport: fakeTransport(), ledger: recordingLedger() });
        await session.close('RUN_SETTLED');

        expect(session.closed).toBe(true);
        expect((await refusalOf(session.exec(EXEC))).reason).toBe('SANDBOX_SESSION_CLOSED');
    });

    it('waits for a create in flight, refuses its exec, and deletes what it made', async () => {
        const transport = fakeTransport();
        let releaseCreate: () => void = () => undefined;
        transport.createSandbox.mockImplementationOnce(
            () => new Promise((resolve) => {
                releaseCreate = () => resolve({ id: 'id-late', name: 'sandbox-late', phase: 'SANDBOX_PHASE_READY' });
            }),
        );
        const ledger = recordingLedger();
        const session = openCodeSandboxSession({ ctx: ctx(), runId: RUN, transport, ledger });

        const exec = session.exec(EXEC);
        await new Promise((r) => setImmediate(r));
        const closing = session.close('RUN_PARKED');
        releaseCreate();

        expect((await refusalOf(exec)).reason).toBe('SANDBOX_SESSION_CLOSED');
        expect(await closing).toEqual({ deleted: 1, failed: 0 });
        expect(transport.execSandbox).not.toHaveBeenCalled();
        expect(ledger.steps.map((s) => s.lifecycle)).toEqual(['SANDBOX_CREATED', 'SANDBOX_DELETED']);
        expect(session.current).toBeNull();
    });

    it('counts a sandbox whose deletion was not confirmed as failed', async () => {
        const transport = fakeTransport();
        const session = openCodeSandboxSession({ ctx: ctx(), runId: RUN, transport, ledger: recordingLedger() });
        await session.exec(EXEC);
        transport.deleteSandbox.mockRejectedValue(new Error('timed out'));

        expect(await session.close('RUN_SETTLED')).toEqual({ deleted: 0, failed: 1 });
    });

    it('sweeps an earlier segment\'s sandbox when this segment ran no code', async () => {
        mockReadLease.mockResolvedValue({ sandboxId: 'old-id', sandboxName: 'old-sandbox', openedAt: new Date() });
        const transport = fakeTransport();
        const session = openCodeSandboxSession({ ctx: ctx(), runId: RUN, transport, ledger: recordingLedger() });

        expect(await session.close('RUN_SETTLED')).toEqual({ deleted: 1, failed: 0 });
        expect(transport.deleteSandbox).toHaveBeenCalledWith({ sandboxName: 'old-sandbox' });
    });

    it('counts an earlier segment\'s sandbox it could not remove as failed', async () => {
        mockReadLease.mockResolvedValue({ sandboxId: 'old-id', sandboxName: 'old-sandbox', openedAt: new Date() });
        const transport = fakeTransport();
        transport.deleteSandbox.mockRejectedValue(new Error('nope'));
        const session = openCodeSandboxSession({ ctx: ctx(), runId: RUN, transport, ledger: recordingLedger() });

        expect(await session.close('RUN_SETTLED')).toEqual({ deleted: 0, failed: 1 });
    });

    it('sweeps nothing at close when the worker no longer holds the run', async () => {
        mockHolds.mockResolvedValue(false);
        const transport = fakeTransport();
        const session = openCodeSandboxSession({ ctx: ctx(), runId: RUN, transport, ledger: recordingLedger() });

        expect(await session.close('LIFETIME_EXCEEDED')).toEqual({ deleted: 0, failed: 0 });
        expect(mockReadLease).not.toHaveBeenCalled();
    });

    it('sweeps after a create that refused while the close waited for it', async () => {
        const transport = fakeTransport();
        transport.createSandbox.mockRejectedValueOnce(new Error('broken'));
        const session = openCodeSandboxSession({ ctx: ctx(), runId: RUN, transport, ledger: recordingLedger() });

        const exec = session.exec(EXEC);
        const closing = session.close('RUN_SETTLED');

        expect((await refusalOf(exec)).reason).toBe('SANDBOX_CREATE_FAILED');
        expect(await closing).toEqual({ deleted: 0, failed: 0 });
        expect(mockReadLease).toHaveBeenCalledTimes(2);
    });

    it.each([
        [new Error('db down'), 'db down'],
        ['pool exhausted', 'pool exhausted'],
    ])('leaves the earlier sandbox for the reconciliation when its lease cannot be read (%p)', async (thrown, text) => {
        mockRunInTenant.mockImplementation(() => Promise.reject(thrown));
        const session = openCodeSandboxSession({ ctx: ctx(), runId: RUN, transport: fakeTransport(), ledger: recordingLedger() });

        expect(await session.close('RUN_SETTLED')).toEqual({ deleted: 0, failed: 0 });
        expect(mockWarn).toHaveBeenCalledWith(
            'code sandbox: the run lease could not be read at close; left for the reconciliation',
            expect.objectContaining({ runId: RUN, error: text }),
        );
    });

    it('returns the same outcome to a second close', async () => {
        const session = openCodeSandboxSession({ ctx: ctx(), runId: RUN, transport: fakeTransport(), ledger: recordingLedger() });
        const first = session.close('RUN_SETTLED');
        expect(session.close('RUN_PARKED')).toBe(first);
    });
});

describe('deleteAndConfirmAbsent', () => {
    it('awaits the absence after an ACCEPTED deletion', async () => {
        const transport = fakeTransport('DELETION_OUTCOME_ACCEPTED');

        expect(await deleteAndConfirmAbsent(transport, 'sandbox-a')).toEqual({
            outcome: 'DELETION_OUTCOME_ACCEPTED', confirmedAbsent: true, error: null,
        });
        expect(transport.awaitDeleted).toHaveBeenCalledWith(expect.objectContaining({ sandboxName: 'sandbox-a' }));
    });

    it('is not confirmed when the wait after an ACCEPTED deletion fails', async () => {
        const transport = fakeTransport('DELETION_OUTCOME_ACCEPTED');
        transport.awaitDeleted.mockRejectedValue(new Error('aborted'));

        expect(await deleteAndConfirmAbsent(transport, 'sandbox-a')).toEqual({
            outcome: 'DELETION_OUTCOME_ACCEPTED', confirmedAbsent: false, error: 'SANDBOX_DELETE_UNCONFIRMED',
        });
    });

    it('names an unreachable gateway', async () => {
        const transport = fakeTransport();
        transport.deleteSandbox.mockRejectedValue(new SandboxUnreachableError('refused'));

        expect(await deleteAndConfirmAbsent(transport, 'sandbox-a')).toEqual({
            outcome: 'DELETION_OUTCOME_UNSPECIFIED', confirmedAbsent: false, error: 'SANDBOX_UNREACHABLE',
        });
    });
});

describe('deleteCodeSandbox', () => {
    const sandbox = { sandboxId: 'id-9', sandboxName: 'sandbox-9' };

    it.each([
        [new Error('row locked'), 'row locked'],
        ['serialization failure', 'serialization failure'],
    ])('still confirms a deleted sandbox whose lease could not be closed (%p)', async (thrown, text) => {
        mockCloseLease.mockRejectedValueOnce(thrown);
        const ledger = recordingLedger();

        const confirmed = await deleteCodeSandbox({ ctx: ctx(), transport: fakeTransport(), ledger, sandbox, reason: 'RUN_SETTLED' });

        expect(confirmed).toBe(true);
        expect(mockWarn).toHaveBeenCalledWith(
            'code sandbox: deleted, but its lease was not closed',
            expect.objectContaining({ sandboxName: 'sandbox-9', error: text }),
        );
        expect(ledger.steps).toEqual([
            { lifecycle: 'SANDBOX_DELETED', facts: expect.objectContaining({ leaseClosed: false, reason: 'RUN_SETTLED' }) },
        ]);
    });

    it.each([
        [new Error('ledger gone'), 'ledger gone'],
        ['ledger gone too', 'ledger gone too'],
    ])('logs a deletion it could not record and still answers (%p)', async (thrown, text) => {
        const ledger: CodeSandboxLedger = { record: jest.fn(async () => Promise.reject(thrown)) };

        const confirmed = await deleteCodeSandbox({ ctx: ctx(), transport: fakeTransport(), ledger, sandbox, reason: 'RUN_PARKED' });

        expect(confirmed).toBe(true);
        expect(mockError).toHaveBeenCalledWith(
            'code sandbox: its deletion was not recorded on the run',
            expect.objectContaining({ lifecycle: 'SANDBOX_DELETED', error: text }),
        );
    });
});
