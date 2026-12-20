/**
 * The deferral store's refusals (Step 2f, canvas 5.1): the rows a resumed
 * segment must NOT continue from, the empty and half-written answers its two
 * list readers must not report, and the park that finds its run no longer
 * RUNNING. Each is a place where reading a row more generously than it was
 * written would resend a conversation nobody decided, or name a proposal no
 * run waits on.
 */
import type { PrismaTx } from '@/lib/db-context';

const mockDeferralFindFirst = jest.fn();
const mockDeferralFindMany = jest.fn();
const mockDeferralCreate = jest.fn();
const mockRunUpdateMany = jest.fn();
const mockDb = {
    workflowRunDeferral: {
        findFirst: mockDeferralFindFirst,
        findMany: mockDeferralFindMany,
        create: mockDeferralCreate,
    },
    workflowRun: { updateMany: mockRunUpdateMany },
};

jest.mock('@/lib/db/rls-middleware', () => ({
    // `@/lib/audit`'s real module (read for strictMock's export list) builds the
    // Prisma client, which composes this extension; the mock passes the client through.
    withRlsTripwireExtension: <T,>(client: T): T => client,
    runInTenantContext: jest.fn(async (_c: unknown, fn: (db: unknown) => unknown) => fn(mockDb)),
}));

const mockRecordStep = jest.fn();
jest.mock('@/lib/agentic/drivers/step-recorder', () => ({
    recordStep: (...args: unknown[]) => mockRecordStep(...args),
}));

const mockClearCheckpoint = jest.fn(async () => undefined);
jest.mock('@/lib/agentic/drivers/checkpoint-store', () => ({
    clearCheckpointInTx: (...args: unknown[]) => mockClearCheckpoint(...(args as [])),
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
    isPersonDecision,
    parkRun,
    readDecidedDeferral,
    readWaitingDeferralsForRuns,
    readWaitingRunsForProposals,
    type ParkInput,
} from '@/lib/agentic/drivers/deferral-store';
import { makeRequestContext } from '../../helpers/make-context';

const ctx = makeRequestContext('ADMIN', { tenantId: 't-1', userId: 'u-1' });
const db = mockDb as unknown as PrismaTx;

beforeEach(() => {
    jest.clearAllMocks();
    // The real recorder runs the extra write in the step's own transaction.
    mockRecordStep.mockImplementation(
        async (_c: unknown, _r: unknown, _s: unknown, _k: unknown, _rec: unknown, _cs: unknown, alsoInTx?: (d: unknown) => Promise<void>) => {
            if (alsoInTx) await alsoInTx(mockDb);
        },
    );
});

describe('isPersonDecision: a decision a person took in the queue', () => {
    it('reads an absent decision as no decision, never as a match', () => {
        expect(isPersonDecision(null)).toBe(false);
        expect(isPersonDecision(undefined)).toBe(false);
        expect(isPersonDecision('')).toBe(false);
    });

    it('takes exactly the three a run resumes on', () => {
        expect(['ACCEPTED', 'EDITED', 'REJECTED', 'NOT_RESUMED', 'EXPIRED'].filter(isPersonDecision)).toEqual([
            'ACCEPTED',
            'EDITED',
            'REJECTED',
        ]);
    });
});

describe('the runs list and the proposals page: which runs wait, and on what', () => {
    it('asks nothing for an empty page of runs', async () => {
        expect(await readWaitingDeferralsForRuns(db, ctx, [])).toEqual(new Map());
        expect(mockDeferralFindMany).not.toHaveBeenCalled();
    });

    it('names the proposal a run waits on, and leaves out a row that names none', async () => {
        mockDeferralFindMany.mockResolvedValueOnce([
            { runId: 'run-1', proposalId: 'prop-1' },
            { runId: 'run-2', proposalId: null },
        ]);
        const waiting = await readWaitingDeferralsForRuns(db, ctx, ['run-1', 'run-2', 'run-3']);
        expect([...waiting]).toEqual([['run-1', 'prop-1']]);
        expect(mockDeferralFindMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { tenantId: 't-1', runId: { in: ['run-1', 'run-2', 'run-3'] }, status: 'WAITING', kind: 'PROPOSAL' },
                take: 3,
            }),
        );
    });

    it('asks nothing for an empty page of proposals', async () => {
        expect(await readWaitingRunsForProposals(db, ctx, [])).toEqual(new Map());
        expect(mockDeferralFindMany).not.toHaveBeenCalled();
    });

    it('names the run waiting on a proposal, and leaves out a row that names no proposal', async () => {
        mockDeferralFindMany.mockResolvedValueOnce([
            { runId: 'run-1', proposalId: 'prop-1' },
            { runId: 'run-2', proposalId: null },
        ]);
        const waiting = await readWaitingRunsForProposals(db, ctx, ['prop-1', 'prop-2']);
        expect([...waiting]).toEqual([['prop-1', 'run-1']]);
    });
});

const decidedRow = (over: Record<string, unknown> = {}) => ({
    id: 'def-1',
    stepSeq: 4,
    toolUseId: 'toolu_1',
    toolCalled: 'propose_risks',
    kind: 'PROPOSAL',
    proposalId: 'prop-1',
    checkpointKey: null,
    decision: 'ACCEPTED',
    transcriptJson: '[]',
    transcriptHash: 'h'.repeat(64),
    model: 'claude-test',
    elapsedMsAtPark: 1200,
    ...over,
});

describe('readDecidedDeferral: a row a resumed segment may continue from', () => {
    it('is null when the run has no DECIDED deferral, so the segment opens as any other', async () => {
        mockDeferralFindFirst.mockResolvedValueOnce(null);
        expect(await readDecidedDeferral(ctx, 'run-1')).toBeNull();
    });

    it('continues from a proposal a person decided, with its transcript', async () => {
        mockDeferralFindFirst.mockResolvedValueOnce(decidedRow({ decision: 'REJECTED' }));
        const decided = await readDecidedDeferral(ctx, 'run-1');
        expect(decided).toEqual(expect.objectContaining({ kind: 'PROPOSAL', decision: 'REJECTED', transcriptJson: '[]' }));
    });

    it('continues from a checkpoint a resume approved', async () => {
        mockDeferralFindFirst.mockResolvedValueOnce(
            decidedRow({ kind: 'CHECKPOINT', proposalId: null, checkpointKey: 'review-step' }),
        );
        expect(await readDecidedDeferral(ctx, 'run-1')).toEqual(
            expect.objectContaining({ kind: 'CHECKPOINT', checkpointKey: 'review-step' }),
        );
    });

    it.each([
        ['a decision no person took', { decision: 'NOT_RESUMED' }],
        ['no decision at all', { decision: null }],
        ['a transcript already cleared', { transcriptJson: null }],
        ['a checkpoint decided other than by approval', { kind: 'CHECKPOINT', proposalId: null, checkpointKey: 'k', decision: 'REJECTED' }],
        ['a checkpoint naming no checkpoint', { kind: 'CHECKPOINT', proposalId: null, checkpointKey: null }],
        ['a proposal deferral naming no proposal', { proposalId: null }],
        ['a kind this store never writes', { kind: 'SOMETHING_ELSE' }],
    ])('reads %s as UNREADABLE, so the engine settles rather than starting afresh', async (_label, over) => {
        mockDeferralFindFirst.mockResolvedValueOnce(decidedRow(over));
        expect(await readDecidedDeferral(ctx, 'run-1')).toBe('UNREADABLE');
    });
});

const parkInput = (over: Partial<ParkInput> = {}): ParkInput => ({
    deferralId: 'def-1',
    runId: 'run-1',
    stepSeq: 6,
    checkpointSeq: 7,
    toolUseId: 'toolu_6',
    toolCalled: 'propose_risks',
    target: { kind: 'PROPOSAL', proposalId: 'prop-1' },
    transcriptJson: '[{"role":"user"}]',
    transcriptHash: 'a'.repeat(64),
    model: 'claude-test',
    elapsedMsAtPark: 3000,
    approvalExpiresAt: new Date('2026-12-27T00:00:00Z'),
    costTokens: 900,
    ...over,
});

describe('parkRun: the run moves to the wait only while it is still RUNNING', () => {
    it('writes nothing more, audits nothing and answers ABORTED when an operator stopped the run first', async () => {
        mockRunUpdateMany.mockResolvedValueOnce({ count: 0 });
        expect(await parkRun(ctx, parkInput())).toBe('ABORTED');
        expect(mockClearCheckpoint).not.toHaveBeenCalled();
        expect(mockAppendAuditEntry).not.toHaveBeenCalled();
    });

    it('passes on any other failure rather than calling it an abort', async () => {
        mockRecordStep.mockRejectedValueOnce(new Error('ledger seq taken'));
        await expect(parkRun(ctx, parkInput())).rejects.toThrow('ledger seq taken');
        expect(mockAppendAuditEntry).not.toHaveBeenCalled();
    });

    it('parks at a flow checkpoint, labels the step so and names the checkpoint, not a proposal', async () => {
        mockRunUpdateMany.mockResolvedValueOnce({ count: 1 });
        const result = await parkRun(ctx, parkInput({ target: { kind: 'CHECKPOINT', checkpointKey: 'review-step' } }));
        expect(result).toBe('PARKED');
        const rec = mockRecordStep.mock.calls[0][4] as { label: string; input: Record<string, unknown> };
        expect(rec.label).toBe('flow-checkpoint');
        expect(rec.input).toEqual(expect.objectContaining({ proposalId: null, checkpointKey: 'review-step' }));
        expect(mockDeferralCreate).toHaveBeenCalledWith({
            data: expect.objectContaining({ kind: 'CHECKPOINT', proposalId: null, checkpointKey: 'review-step' }),
        });
        expect(mockRunUpdateMany).toHaveBeenCalledWith(
            expect.objectContaining({ data: expect.objectContaining({ status: 'AWAITING_APPROVAL', stepCount: 8 }) }),
        );
        expect(mockClearCheckpoint).toHaveBeenCalledWith(mockDb, 't-1', 'run-1');
    });

    it('audits a park made through an API key as the key, never as a person', async () => {
        mockRunUpdateMany.mockResolvedValueOnce({ count: 1 });
        const keyCtx = makeRequestContext('ADMIN', { tenantId: 't-1', apiKeyId: 'key-1' });
        expect(await parkRun(keyCtx, parkInput())).toBe('PARKED');
        expect(mockAppendAuditEntry).toHaveBeenCalledWith(
            expect.objectContaining({ actorType: 'API_KEY', action: 'WORKFLOW_RUN_DEFERRED' }),
        );
    });

    it('audits a person\'s park as the person, carrying the proposal and never the transcript', async () => {
        mockRunUpdateMany.mockResolvedValueOnce({ count: 1 });
        expect(await parkRun(ctx, parkInput())).toBe('PARKED');
        const entry = (mockAppendAuditEntry.mock.calls[0] as unknown[])[0] as { actorType: string; detailsJson: Record<string, unknown> };
        expect(entry.actorType).toBe('USER');
        expect(entry.detailsJson).toEqual(expect.objectContaining({ kind: 'PROPOSAL', proposalId: 'prop-1', checkpointKey: null }));
        expect(JSON.stringify(entry)).not.toContain('"role":"user"');
    });

    it('still answers PARKED when the audit write fails after the commit', async () => {
        mockRunUpdateMany.mockResolvedValueOnce({ count: 1 });
        mockAppendAuditEntry.mockRejectedValueOnce(new Error('audit down'));
        expect(await parkRun(ctx, parkInput())).toBe('PARKED');
    });
});
