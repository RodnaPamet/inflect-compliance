/**
 * The checkpoint store's fences and anchors (`src/lib/agentic/drivers/checkpoint-store.ts`,
 * #5854 item 3): the answers a retried, taken-over or unleased segment gets
 * that the engine tests never reach.
 *
 * - An execution with no lease reads and writes nothing, and costs no query.
 * - A row whose transcript is present but whose companions are not is
 *   UNREADABLE, never a conversation to continue.
 * - Closing a checkpoint for a run that is not there says so.
 * - The anchor: a settled row is never re-anchored; a resume of a PAUSED
 *   segment takes the paused segment's start; a worker that lost the run gets
 *   LEASE_LOST.
 * - The pause of a retried segment: a run no longer RUNNING writes nothing, a
 *   fence that refused the step writes nothing, any other failure is thrown,
 *   and a key's pause is audited as the key's.
 *
 * The database is a fake handed in by the tenant-context wrapper; the step
 * recorder and the lease check are mocked, so each test states what the
 * fence answered.
 */
const mockCheckpointFindFirst = jest.fn();
const mockCheckpointUpdateMany = jest.fn();
const mockCheckpointCreate = jest.fn();
const mockRunFindFirst = jest.fn();
const mockRunUpdateMany = jest.fn();
const mockDb = {
    workflowRunCheckpoint: {
        findFirst: mockCheckpointFindFirst,
        updateMany: mockCheckpointUpdateMany,
        create: mockCheckpointCreate,
    },
    workflowRun: { findFirst: mockRunFindFirst, updateMany: mockRunUpdateMany },
};

const mockRunInTenantContext = jest.fn(async (_c: unknown, fn: (db: unknown) => unknown) => fn(mockDb));
jest.mock('@/lib/db/rls-middleware', () => ({
    // `@/lib/audit`'s real module (read for strictMock's export list) builds the
    // Prisma client, which composes this extension; the mock passes the client through.
    withRlsTripwireExtension: <T,>(client: T): T => client,
    runInTenantContext: (c: unknown, fn: (db: unknown) => unknown) => mockRunInTenantContext(c, fn),
}));

const mockHoldsRunLease = jest.fn(async () => true);
jest.mock('@/lib/agentic/run-lease', () => ({
    holdsRunLeaseInTx: (...args: unknown[]) => mockHoldsRunLease(...(args as [])),
}));

const mockRecordStep = jest.fn();
jest.mock('@/lib/agentic/drivers/step-recorder', () => ({
    recordStep: (...args: unknown[]) => mockRecordStep(...args),
}));

const mockAppendAuditEntry = jest.fn(async () => undefined);
// `strictMock`: `@/lib/audit` is a guarded barrel (partial-mock-of-a-guarded-barrel),
// so an export this fixture forgot fails loudly rather than resolving undefined.
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntry: (...args: unknown[]) => mockAppendAuditEntry(...(args as [])),
    }),
);

import { strictMock } from '../../helpers/strict-mock';
import {
    anchorSegment,
    closeCheckpointForRun,
    pauseRetriedSegment,
    readCheckpoint,
    writeCheckpoint,
} from '@/lib/agentic/drivers/checkpoint-store';
import { makeRequestContext } from '../../helpers/make-context';

const leased = makeRequestContext('ADMIN', { tenantId: 't-1', userId: 'u-1', runLeaseToken: 'lease-1' });
const unleased = makeRequestContext('ADMIN', { tenantId: 't-1', userId: 'u-1' });

const turn = {
    transcriptJson: '[]',
    transcriptHash: 'h-t',
    resultsJson: '{}',
    resultsHash: 'h-r',
    atSeq: 4,
    elapsedMs: 1200,
    costTokens: 300,
};

beforeEach(() => {
    jest.clearAllMocks();
    mockHoldsRunLease.mockResolvedValue(true);
    // The real recorder runs the extra write in the step's own transaction.
    mockRecordStep.mockImplementation(
        async (_c: unknown, _r: unknown, _s: unknown, _k: unknown, _rec: unknown, _cs: unknown, alsoInTx?: (d: unknown) => Promise<void>) => {
            if (alsoInTx) await alsoInTx(mockDb);
        },
    );
});

describe('an execution with no lease', () => {
    it('reads no checkpoint and costs no query', async () => {
        await expect(readCheckpoint(unleased, 'run-1')).resolves.toBeNull();
        expect(mockRunInTenantContext).not.toHaveBeenCalled();
    });

    it('writes no checkpoint, reports the write as done, and costs no query', async () => {
        await expect(writeCheckpoint(unleased, 'run-1', turn)).resolves.toBe(true);
        expect(mockRunInTenantContext).not.toHaveBeenCalled();
        expect(mockCheckpointUpdateMany).not.toHaveBeenCalled();
    });
});

describe('readCheckpoint', () => {
    it.each([
        ['no transcript hash', { transcriptHash: null }],
        ['no seq', { atSeq: null }],
        ['no elapsed time', { elapsedMs: null }],
        ['no token count', { costTokens: null }],
    ])('reads a transcript with %s as UNREADABLE', async (_label, missing) => {
        mockCheckpointFindFirst.mockResolvedValueOnce({
            ...turn,
            inFlightToolUseId: null,
            ...missing,
        });
        await expect(readCheckpoint(leased, 'run-1')).resolves.toBe('UNREADABLE');
    });
});

describe('closeCheckpointForRun', () => {
    it('says NO_RUN for a run the tenant does not hold, and touches no checkpoint', async () => {
        mockRunFindFirst.mockResolvedValueOnce(null);
        await expect(closeCheckpointForRun(leased, 'run-gone')).resolves.toBe('NO_RUN');
        expect(mockCheckpointUpdateMany).not.toHaveBeenCalled();
    });
});

describe('anchorSegment', () => {
    it('anchors a first attempt at its own start when no options are given', async () => {
        mockCheckpointFindFirst.mockResolvedValueOnce(null);
        mockCheckpointUpdateMany.mockResolvedValueOnce({ count: 1 });
        await expect(anchorSegment(leased, 'run-1', 'seg-a', 7)).resolves.toEqual({ retry: false, continuesFromSeq: null });
        expect(mockCheckpointUpdateMany).toHaveBeenCalledWith({
            where: { tenantId: 't-1', runId: 'run-1', settledAt: null },
            data: { segmentKey: 'seg-a', segmentFromSeq: 7 },
        });
    });

    it('never re-anchors a settled row', async () => {
        mockCheckpointFindFirst.mockResolvedValueOnce({ segmentKey: 'seg-old', segmentFromSeq: 2, settledAt: new Date('2026-12-01T00:00:00Z') });
        await expect(anchorSegment(leased, 'run-1', 'seg-new', 9)).resolves.toEqual({ retry: false, continuesFromSeq: null });
        expect(mockCheckpointUpdateMany).not.toHaveBeenCalled();
        expect(mockCheckpointCreate).not.toHaveBeenCalled();
    });

    it("takes over a paused segment's start when it continues a PAUSED run", async () => {
        mockCheckpointFindFirst.mockResolvedValueOnce({ segmentKey: 'seg-paused', segmentFromSeq: 3, settledAt: null });
        mockCheckpointUpdateMany.mockResolvedValueOnce({ count: 1 });
        await expect(anchorSegment(leased, 'run-1', 'seg-resume', 11, { continuePaused: true })).resolves.toEqual({
            retry: false,
            continuesFromSeq: 3,
        });
        expect(mockCheckpointUpdateMany).toHaveBeenCalledWith({
            where: { tenantId: 't-1', runId: 'run-1', settledAt: null },
            data: { segmentKey: 'seg-resume', segmentFromSeq: 3 },
        });
    });

    it('anchors at its own start when it continues a paused row that carries no anchor', async () => {
        mockCheckpointFindFirst.mockResolvedValueOnce({ segmentKey: null, segmentFromSeq: null, settledAt: null });
        mockCheckpointUpdateMany.mockResolvedValueOnce({ count: 1 });
        await expect(anchorSegment(leased, 'run-1', 'seg-resume', 11, { continuePaused: true })).resolves.toEqual({
            retry: false,
            continuesFromSeq: null,
        });
        expect(mockCheckpointUpdateMany).toHaveBeenCalledWith(
            expect.objectContaining({ data: { segmentKey: 'seg-resume', segmentFromSeq: 11 } }),
        );
    });

    it('answers LEASE_LOST, writing nothing, for a worker that lost the run', async () => {
        mockHoldsRunLease.mockResolvedValueOnce(false);
        await expect(anchorSegment(leased, 'run-1', 'seg-a', 7)).resolves.toBe('LEASE_LOST');
        expect(mockCheckpointFindFirst).not.toHaveBeenCalled();
        expect(mockCheckpointUpdateMany).not.toHaveBeenCalled();
    });
});

describe('pauseRetriedSegment', () => {
    const input = { checkpointSeq: 6, segmentFromSeq: 2, engine: 'flue' };

    it('writes nothing and answers NOT_RUNNING when the run has left RUNNING', async () => {
        mockRunUpdateMany.mockResolvedValueOnce({ count: 0 });
        await expect(pauseRetriedSegment(leased, 'run-1', input)).resolves.toBe('NOT_RUNNING');
        expect(mockAppendAuditEntry).not.toHaveBeenCalled();
    });

    it('answers LEASE_LOST when the fence refused the step', async () => {
        mockRecordStep.mockResolvedValueOnce(undefined);
        await expect(pauseRetriedSegment(leased, 'run-1', input)).resolves.toBe('LEASE_LOST');
        expect(mockRunUpdateMany).not.toHaveBeenCalled();
        expect(mockAppendAuditEntry).not.toHaveBeenCalled();
    });

    it('throws any other failure of the transaction', async () => {
        mockRecordStep.mockRejectedValueOnce(new Error('connection reset'));
        await expect(pauseRetriedSegment(leased, 'run-1', input)).rejects.toThrow('connection reset');
        expect(mockAppendAuditEntry).not.toHaveBeenCalled();
    });

    it("audits a key's pause as the key's", async () => {
        const keyCtx = makeRequestContext('ADMIN', { tenantId: 't-1', userId: 'u-1', runLeaseToken: 'lease-1', apiKeyId: 'key-1' });
        mockRunUpdateMany.mockResolvedValueOnce({ count: 1 });
        await expect(pauseRetriedSegment(keyCtx, 'run-1', input)).resolves.toBe('PAUSED');
        expect(mockRunUpdateMany).toHaveBeenCalledWith({
            where: { id: 'run-1', tenantId: 't-1', status: 'RUNNING' },
            data: { status: 'PAUSED', stepCount: 7 },
        });
        expect(mockAppendAuditEntry).toHaveBeenCalledWith(
            expect.objectContaining({ actorType: 'API_KEY', action: 'WORKFLOW_RUN_RETRY_PAUSED', entityId: 'run-1' }),
        );
    });
});
