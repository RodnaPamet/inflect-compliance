/**
 * The decision hook for a parked run, over a fake transaction: a person's
 * decision claims the deferral then the run and enqueues one segment, an
 * expiry fails the run by name, a lost claim or an aborted run resumes
 * nothing, a failure never throws to the decision path, and a flow
 * checkpoint expires only past its window.
 */
jest.mock('@/lib/db/rls-middleware', () => ({
    runInTenantContext: (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb),
    withRlsTripwireExtension: <T,>(client: T): T => client,
}));
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: (...a: unknown[]) => mockEnqueue(...a),
}));
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntry: (...a: unknown[]) => mockAudit(...a),
    }),
);
jest.mock('@/lib/observability/logger', () => ({
    logger: { info: jest.fn(), warn: (...a: unknown[]) => mockWarn(...a), error: jest.fn(), debug: jest.fn() },
}));

import { strictMock } from '../../helpers/strict-mock';
import { makeRequestContext } from '../../helpers/make-context';
import {
    CHECKPOINT_AGENT_RETIRED_MESSAGE,
    CHECKPOINT_EXPIRED_MESSAGE,
    DEFERRAL_AGENT_RETIRED_MESSAGE,
    DEFERRAL_EXPIRED_MESSAGE,
    decideCheckpointOnResumeInTx,
    settleDeferralForProposal,
    settleExpiredCheckpoint,
    settleRetiredAgentDeferralsInTx,
} from '@/app-layer/usecases/workflow-run-deferrals';
import { agentRunExecuteJobId } from '@/app-layer/jobs/agent-run-job-id';
import type { PrismaTx } from '@/lib/db-context';

const mockEnqueue = jest.fn();
const mockAudit = jest.fn();
const mockWarn = jest.fn();

const deferralFindFirst = jest.fn();
const deferralUpdateMany = jest.fn();
const deferralFindMany = jest.fn();
const proposalFindFirst = jest.fn();
const runUpdateMany = jest.fn();
const runFindFirst = jest.fn();
const stepFindFirst = jest.fn();
const stepUpdate = jest.fn();

const mockDb = {
    workflowRunDeferral: { findFirst: deferralFindFirst, updateMany: deferralUpdateMany, findMany: deferralFindMany },
    agentProposal: { findFirst: proposalFindFirst },
    workflowRun: { updateMany: runUpdateMany, findFirst: runFindFirst },
    workflowStep: { findFirst: stepFindFirst, update: stepUpdate },
};
const tx = mockDb as unknown as PrismaTx;

const ctx = makeRequestContext('ADMIN', { tenantId: 'tenant-1', userId: 'user-petar', requestId: 'req-1' });
const DEFERRAL = { id: 'def-1', runId: 'run-1', stepSeq: 4, elapsedMsAtPark: 60_000 };

function arguments0(fn: jest.Mock, i = 0): Record<string, unknown> {
    return fn.mock.calls[i][0] as Record<string, unknown>;
}

beforeEach(() => {
    jest.resetAllMocks();
    mockAudit.mockResolvedValue(undefined);
    mockEnqueue.mockResolvedValue(undefined);
    stepUpdate.mockResolvedValue({});
});

describe('settleDeferralForProposal', () => {
    it('answers NO_DEFERRAL when no run waits on the proposal', async () => {
        deferralFindFirst.mockResolvedValue(null);
        proposalFindFirst.mockResolvedValue({ status: 'ACCEPTED', reviewedByUserId: 'user-maria' });
        await expect(settleDeferralForProposal(ctx, 'prop-1')).resolves.toBe('NO_DEFERRAL');
        expect(deferralUpdateMany).not.toHaveBeenCalled();
    });

    it('answers NOT_A_DECISION for a still-pending proposal and for one that is gone', async () => {
        deferralFindFirst.mockResolvedValue(DEFERRAL);
        proposalFindFirst.mockResolvedValueOnce({ status: 'PENDING', reviewedByUserId: null });
        await expect(settleDeferralForProposal(ctx, 'prop-1')).resolves.toBe('NOT_A_DECISION');
        proposalFindFirst.mockResolvedValueOnce(null);
        await expect(settleDeferralForProposal(ctx, 'prop-1')).resolves.toBe('NOT_A_DECISION');
        expect(deferralUpdateMany).not.toHaveBeenCalled();
    });

    it('resumes on a person decision: claims both rows, closes the checkpoint, audits and enqueues one segment', async () => {
        deferralFindFirst.mockResolvedValue(DEFERRAL);
        proposalFindFirst.mockResolvedValue({ status: 'EDITED', reviewedByUserId: 'user-maria' });
        deferralUpdateMany.mockResolvedValue({ count: 1 });
        runUpdateMany.mockResolvedValue({ count: 1 });
        stepFindFirst.mockResolvedValue({ id: 'step-9' });
        const startedAt = new Date('2026-12-01T00:00:00Z');
        const updatedAt = new Date('2026-12-20T10:00:00Z');
        runFindFirst.mockResolvedValue({ startedAt, updatedAt });

        await expect(settleDeferralForProposal(ctx, 'prop-1')).resolves.toBe('RESUMING');

        expect((arguments0(deferralUpdateMany).data as Record<string, unknown>).decidedByUserId).toBe('user-maria');
        expect((arguments0(deferralUpdateMany).data as Record<string, unknown>).decision).toBe('EDITED');
        expect(arguments0(runUpdateMany).data).toEqual({ status: 'RUNNING' });
        expect(stepFindFirst.mock.calls[0][0].where.seq).toEqual({ gt: 4 });
        expect(stepUpdate).toHaveBeenCalledWith({
            where: { id: 'step-9' },
            data: {
                status: 'DONE',
                actorUserId: 'user-maria',
                outputJson: JSON.stringify({ decision: 'EDITED', proposalId: 'prop-1' }),
            },
        });
        expect(arguments0(mockAudit)).toMatchObject({
            userId: 'user-maria',
            action: 'WORKFLOW_RUN_RESUMED',
            detailsJson: { reason: 'DEFERRAL_DECIDED', proposalId: 'prop-1', decision: 'EDITED', deferralId: 'def-1' },
        });
        const [job, payload, opts] = mockEnqueue.mock.calls[0];
        expect(job).toBe('agent-run-execute');
        expect(payload.segment).toBe(updatedAt.getTime());
        expect(payload.clockBase).toBeGreaterThan(startedAt.getTime());
        expect(opts).toEqual({ jobId: agentRunExecuteJobId('run-1', updatedAt) });
    });

    it('names the caller as decider when the queue recorded nobody, and skips a missing checkpoint step', async () => {
        deferralFindFirst.mockResolvedValue(DEFERRAL);
        proposalFindFirst.mockResolvedValue({ status: 'ACCEPTED', reviewedByUserId: null });
        deferralUpdateMany.mockResolvedValue({ count: 1 });
        runUpdateMany.mockResolvedValue({ count: 1 });
        stepFindFirst.mockResolvedValue(null);
        runFindFirst.mockResolvedValue(null);

        await expect(settleDeferralForProposal(ctx, 'prop-1')).resolves.toBe('RESUMING');
        expect((arguments0(deferralUpdateMany).data as Record<string, unknown>).decidedByUserId).toBe('user-petar');
        expect(stepUpdate).not.toHaveBeenCalled();
        const [, payload] = mockEnqueue.mock.calls[0];
        // With no run row read back, the start counts as now, which is later
        // than now less the parked time, so the clock base is never earlier than it.
        expect(payload.clockBase).toBeGreaterThan(Date.now() - 30_000);
        expect(payload.clockBase).toBeLessThanOrEqual(Date.now());
    });

    it('still resumes when the audit write fails', async () => {
        deferralFindFirst.mockResolvedValue(DEFERRAL);
        proposalFindFirst.mockResolvedValue({ status: 'REJECTED', reviewedByUserId: 'user-elena' });
        deferralUpdateMany.mockResolvedValue({ count: 1 });
        runUpdateMany.mockResolvedValue({ count: 1 });
        stepFindFirst.mockResolvedValue(null);
        runFindFirst.mockResolvedValue({ startedAt: new Date(), updatedAt: new Date() });
        mockAudit.mockRejectedValue(new Error('audit down'));
        await expect(settleDeferralForProposal(ctx, 'prop-1')).resolves.toBe('RESUMING');
        expect(mockEnqueue).toHaveBeenCalledTimes(1);
    });

    it('answers ALREADY_TAKEN when another decision claimed the deferral first, and touches the run no further', async () => {
        deferralFindFirst.mockResolvedValue(DEFERRAL);
        proposalFindFirst.mockResolvedValue({ status: 'ACCEPTED', reviewedByUserId: 'user-maria' });
        deferralUpdateMany.mockResolvedValue({ count: 0 });
        await expect(settleDeferralForProposal(ctx, 'prop-1')).resolves.toBe('ALREADY_TAKEN');
        expect(runUpdateMany).not.toHaveBeenCalled();
        expect(mockEnqueue).not.toHaveBeenCalled();
    });

    it('settles the deferral and clears the transcript when the run is no longer parked', async () => {
        deferralFindFirst.mockResolvedValue(DEFERRAL);
        proposalFindFirst.mockResolvedValue({ status: 'ACCEPTED', reviewedByUserId: 'user-maria' });
        deferralUpdateMany.mockResolvedValue({ count: 1 });
        runUpdateMany.mockResolvedValue({ count: 0 });
        await expect(settleDeferralForProposal(ctx, 'prop-1')).resolves.toBe('RUN_NOT_PARKED');
        const second = arguments0(deferralUpdateMany, 1);
        expect((second.where as Record<string, unknown>).status).toBe('DECIDED');
        expect(second.data).toMatchObject({ status: 'SETTLED', transcriptJson: null });
        expect(mockAudit).not.toHaveBeenCalled();
        expect(mockEnqueue).not.toHaveBeenCalled();
    });

    it('fails a still-parked run by name on an expired proposal and audits it as the system', async () => {
        deferralFindFirst.mockResolvedValue(DEFERRAL);
        proposalFindFirst.mockResolvedValue({ status: 'EXPIRED', reviewedByUserId: null });
        deferralUpdateMany.mockResolvedValue({ count: 1 });
        stepFindFirst.mockResolvedValue({ id: 'step-9' });
        runUpdateMany.mockResolvedValue({ count: 1 });

        await expect(settleDeferralForProposal(ctx, 'prop-1')).resolves.toBe('SETTLED_EXPIRED');
        expect(arguments0(deferralUpdateMany).data).toMatchObject({ status: 'SETTLED', decision: 'EXPIRED', transcriptJson: null });
        expect(stepUpdate.mock.calls[0][0].data).toMatchObject({ status: 'SKIPPED', actorUserId: null });
        expect(arguments0(runUpdateMany).data).toMatchObject({ status: 'FAILED', errorMessage: DEFERRAL_EXPIRED_MESSAGE });
        expect(arguments0(mockAudit)).toMatchObject({
            userId: null,
            actorType: 'SYSTEM',
            action: 'WORKFLOW_RUN_FAILED',
            detailsJson: { reason: DEFERRAL_EXPIRED_MESSAGE, proposalId: 'prop-1' },
        });
    });

    it('leaves an operator-aborted run alone on expiry and writes no audit row', async () => {
        deferralFindFirst.mockResolvedValue(DEFERRAL);
        proposalFindFirst.mockResolvedValue({ status: 'EXPIRED', reviewedByUserId: null });
        deferralUpdateMany.mockResolvedValue({ count: 1 });
        stepFindFirst.mockResolvedValue(null);
        runUpdateMany.mockResolvedValue({ count: 0 });
        await expect(settleDeferralForProposal(ctx, 'prop-1')).resolves.toBe('SETTLED_EXPIRED');
        expect(mockAudit).not.toHaveBeenCalled();
    });

    it('answers ALREADY_TAKEN on expiry when the deferral was settled first', async () => {
        deferralFindFirst.mockResolvedValue(DEFERRAL);
        proposalFindFirst.mockResolvedValue({ status: 'EXPIRED', reviewedByUserId: null });
        deferralUpdateMany.mockResolvedValue({ count: 0 });
        await expect(settleDeferralForProposal(ctx, 'prop-1')).resolves.toBe('ALREADY_TAKEN');
        expect(runUpdateMany).not.toHaveBeenCalled();
    });

    it('swallows an expiry audit failure', async () => {
        deferralFindFirst.mockResolvedValue(DEFERRAL);
        proposalFindFirst.mockResolvedValue({ status: 'EXPIRED', reviewedByUserId: null });
        deferralUpdateMany.mockResolvedValue({ count: 1 });
        stepFindFirst.mockResolvedValue(null);
        runUpdateMany.mockResolvedValue({ count: 1 });
        mockAudit.mockRejectedValue(new Error('audit down'));
        await expect(settleDeferralForProposal(ctx, 'prop-1')).resolves.toBe('SETTLED_EXPIRED');
    });

    it('never throws to the decision path: an Error and a non-Error both answer ERROR and are logged', async () => {
        deferralFindFirst.mockRejectedValueOnce(new Error('db down'));
        await expect(settleDeferralForProposal(ctx, 'prop-1')).resolves.toBe('ERROR');
        expect(mockWarn.mock.calls[0][1]).toMatchObject({ proposalId: 'prop-1', error: 'db down' });

        deferralFindFirst.mockRejectedValueOnce('a string');
        await expect(settleDeferralForProposal(ctx, 'prop-1')).resolves.toBe('ERROR');
        expect(mockWarn.mock.calls[1][1]).toMatchObject({ error: 'a non-Error value was thrown' });
    });
});

describe('settleRetiredAgentDeferralsInTx', () => {
    it('fails proposal and checkpoint runs with their own reasons, settles the deferrals and bounds the id list query', async () => {
        deferralFindMany.mockResolvedValue([{ runId: 'run-1' }, { runId: 'run-2' }]);
        runUpdateMany.mockResolvedValueOnce({ count: 2 }).mockResolvedValueOnce({ count: 1 });
        deferralUpdateMany.mockResolvedValue({ count: 3 });
        const now = new Date('2026-12-20T10:00:00Z');

        const out = await settleRetiredAgentDeferralsInTx(tx, ctx, 'agent-1', now, 5);
        expect(out).toEqual({ count: 3, ids: ['run-1', 'run-2'] });
        expect(arguments0(deferralFindMany).take).toBe(6);
        expect(arguments0(runUpdateMany, 0).data).toMatchObject({ errorMessage: DEFERRAL_AGENT_RETIRED_MESSAGE });
        expect(arguments0(runUpdateMany, 1).data).toMatchObject({ errorMessage: CHECKPOINT_AGENT_RETIRED_MESSAGE });
        expect(arguments0(deferralUpdateMany).data).toMatchObject({ status: 'SETTLED', decision: 'EXPIRED', transcriptJson: null });
    });
});

describe('decideCheckpointOnResumeInTx', () => {
    it('decides a waiting checkpoint as ACCEPTED by the resumer', async () => {
        deferralUpdateMany.mockResolvedValue({ count: 1 });
        await expect(decideCheckpointOnResumeInTx(tx, ctx, 'run-1', new Date())).resolves.toBe(true);
        expect(arguments0(deferralUpdateMany).data).toMatchObject({
            status: 'DECIDED',
            decision: 'ACCEPTED',
            decidedByUserId: 'user-petar',
        });
    });

    it('answers false for a run with no waiting checkpoint', async () => {
        deferralUpdateMany.mockResolvedValue({ count: 0 });
        await expect(decideCheckpointOnResumeInTx(tx, ctx, 'run-1', new Date())).resolves.toBe(false);
    });
});

describe('settleExpiredCheckpoint', () => {
    const CP = { id: 'def-cp', runId: 'run-1', stepSeq: 2 };
    const past = new Date(Date.now() - 60_000);

    it('answers ALREADY_TAKEN for a run with no window, a window still open, or no run at all', async () => {
        runFindFirst.mockResolvedValueOnce({ status: 'AWAITING_APPROVAL', approvalExpiresAt: null });
        await expect(settleExpiredCheckpoint(ctx, CP)).resolves.toBe('ALREADY_TAKEN');
        runFindFirst.mockResolvedValueOnce({ status: 'AWAITING_APPROVAL', approvalExpiresAt: new Date(Date.now() + 3_600_000) });
        await expect(settleExpiredCheckpoint(ctx, CP)).resolves.toBe('ALREADY_TAKEN');
        runFindFirst.mockResolvedValueOnce(null);
        await expect(settleExpiredCheckpoint(ctx, CP)).resolves.toBe('ALREADY_TAKEN');
        expect(deferralUpdateMany).not.toHaveBeenCalled();
    });

    it('answers ALREADY_TAKEN when a resume took the row first', async () => {
        runFindFirst.mockResolvedValue({ status: 'AWAITING_APPROVAL', approvalExpiresAt: past });
        deferralUpdateMany.mockResolvedValue({ count: 0 });
        await expect(settleExpiredCheckpoint(ctx, CP)).resolves.toBe('ALREADY_TAKEN');
        expect(runUpdateMany).not.toHaveBeenCalled();
    });

    it('fails a parked run past its window by name and audits it', async () => {
        runFindFirst.mockResolvedValue({ status: 'AWAITING_APPROVAL', approvalExpiresAt: past });
        deferralUpdateMany.mockResolvedValue({ count: 1 });
        stepFindFirst.mockResolvedValue({ id: 'step-3' });
        runUpdateMany.mockResolvedValue({ count: 1 });
        await expect(settleExpiredCheckpoint(ctx, CP)).resolves.toBe('SETTLED_EXPIRED');
        expect(stepUpdate.mock.calls[0][0].data).toMatchObject({
            status: 'SKIPPED',
            outputJson: JSON.stringify({ decision: 'EXPIRED' }),
        });
        expect(arguments0(runUpdateMany).data).toMatchObject({ status: 'FAILED', errorMessage: CHECKPOINT_EXPIRED_MESSAGE });
        expect(arguments0(mockAudit)).toMatchObject({
            action: 'WORKFLOW_RUN_FAILED',
            detailsJson: { reason: 'tool_runner_checkpoint_expired', deferralId: 'def-cp' },
        });
    });

    it('settles the deferral but writes no audit row when an operator already aborted the run, and swallows an audit failure', async () => {
        runFindFirst.mockResolvedValue({ status: 'ABORTED', approvalExpiresAt: past });
        deferralUpdateMany.mockResolvedValue({ count: 1 });
        stepFindFirst.mockResolvedValue(null);
        runUpdateMany.mockResolvedValueOnce({ count: 0 });
        await expect(settleExpiredCheckpoint(ctx, CP)).resolves.toBe('SETTLED_EXPIRED');
        expect(mockAudit).not.toHaveBeenCalled();

        runUpdateMany.mockResolvedValueOnce({ count: 1 });
        mockAudit.mockRejectedValue(new Error('audit down'));
        await expect(settleExpiredCheckpoint(ctx, CP)).resolves.toBe('SETTLED_EXPIRED');
    });

    it('never throws to the sweep: an Error and a non-Error answer ERROR and are logged', async () => {
        runFindFirst.mockRejectedValueOnce(new Error('db down'));
        await expect(settleExpiredCheckpoint(ctx, CP)).resolves.toBe('ERROR');
        expect(mockWarn.mock.calls[0][1]).toMatchObject({ runId: 'run-1', error: 'db down' });
        runFindFirst.mockRejectedValueOnce(42);
        await expect(settleExpiredCheckpoint(ctx, CP)).resolves.toBe('ERROR');
        expect(mockWarn.mock.calls[1][1]).toMatchObject({ error: 'a non-Error value was thrown' });
    });
});
