/**
 * How a run row is settled (`src/lib/agentic/drivers/run-settlement.ts`), at
 * the arms the engine suites do not reach on their own: a write that finds no
 * row and is NOT a settlement, an operator's abort landing before each of the
 * four settle helpers, a lost lease on a write that carries no status, and the
 * actor and metadata each helper writes for a credential rather than a person.
 *
 * The database is a double that answers `update` and `findFirst` the way the
 * rule needs: a throw for "no row matched", then the row a settlement reads
 * back. The real-database behaviour of the abort rule is in the Flue and Tool
 * Runner integration suites.
 */
import { strictMock } from '../../helpers/strict-mock';

const mockUpdate = jest.fn();
const mockFindFirst = jest.fn();
const mockAppendAudit = jest.fn();
const mockGuardBlock = jest.fn();
const mockCapHalt = jest.fn();

jest.mock('@/lib/db/rls-middleware', () => ({
    runInTenantContext: (_ctx: unknown, fn: (db: unknown) => unknown) =>
        fn({ workflowRun: { update: mockUpdate, findFirst: mockFindFirst } }),
    withRlsTripwireExtension: <T,>(client: T): T => client,
}));
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntry: (...args: unknown[]) => mockAppendAudit(...args),
    }),
);
jest.mock('@/lib/observability/metrics', () => ({
    ...jest.requireActual('@/lib/observability/metrics'),
    recordAgentGuardBlock: (...args: unknown[]) => mockGuardBlock(...args),
    recordAgentRunCapHalt: (...args: unknown[]) => mockCapHalt(...args),
}));

import {
    failRun,
    haltRunAtCap,
    haltRunAtGuard,
    haltRunAtKill,
    isRunAborted,
    updateRun,
} from '@/lib/agentic/drivers/run-settlement';
import type { RunCapHalt } from '@/lib/agentic/run-caps';
import type { RequestContext } from '@/app-layer/types';
import { makeRequestContext } from '../../helpers/make-context';

const RUN = 'run-1';
const NO_ROW = Object.assign(new Error('No record was found for an update.'), { code: 'P2025' });

const personCtx = (): RequestContext => makeRequestContext('ADMIN', { tenantId: 'tenant-1', userId: 'user-1' });
const keyCtx = (): RequestContext => ({ ...personCtx(), apiKeyId: 'key-1', agentId: 'agent-1' });
const leasedCtx = (token = 'lease-mine'): RequestContext => ({ ...personCtx(), runLeaseToken: token });

const HALT: RunCapHalt = {
    kind: 'STEPS',
    limit: 10,
    source: 'POLICY_CARD',
    used: 10,
    refused: 1,
    message: 'run halted at its step ceiling',
};

/** The row an aborted run reads back. */
function rowAborted() {
    mockUpdate.mockRejectedValue(NO_ROW);
    mockFindFirst.mockResolvedValue({ status: 'ABORTED', errorMessage: 'stopped', leaseHolder: null });
}

beforeEach(() => {
    mockUpdate.mockReset().mockResolvedValue({ id: RUN });
    mockFindFirst.mockReset().mockResolvedValue(null);
    mockAppendAudit.mockReset().mockResolvedValue(undefined);
    mockGuardBlock.mockReset();
    mockCapHalt.mockReset();
});

describe('updateRun when no row matched', () => {
    it('rethrows for a write with no status and no lease, without reading the row', async () => {
        mockUpdate.mockRejectedValue(NO_ROW);

        await expect(updateRun(personCtx(), RUN, { costTokens: 12 })).rejects.toBe(NO_ROW);
        expect(mockFindFirst).not.toHaveBeenCalled();
        expect(mockUpdate).toHaveBeenCalledWith(
            expect.objectContaining({ where: { id: RUN }, omit: { driver: true } }),
        );
    });

    it('rethrows a settlement whose row is there but not aborted, when no lease is held', async () => {
        mockUpdate.mockRejectedValue(NO_ROW);
        mockFindFirst.mockResolvedValue({ status: 'COMPLETED', errorMessage: null, leaseHolder: null });

        await expect(updateRun(personCtx(), RUN, { status: 'FAILED' })).rejects.toBe(NO_ROW);
        expect(mockFindFirst).toHaveBeenCalledWith({
            where: { id: RUN, tenantId: 'tenant-1' },
            select: { status: true, errorMessage: true, leaseHolder: true },
        });
    });

    it('rethrows a settlement whose row is gone', async () => {
        mockUpdate.mockRejectedValue(NO_ROW);
        mockFindFirst.mockResolvedValue(null);

        await expect(updateRun(personCtx(), RUN, { status: 'FAILED' })).rejects.toBe(NO_ROW);
    });

    it('writes nothing more for a worker whose lease another holder took, status or not', async () => {
        mockUpdate.mockRejectedValue(NO_ROW);
        mockFindFirst.mockResolvedValue({ status: 'RUNNING', errorMessage: null, leaseHolder: 'lease-theirs' });

        await expect(updateRun(leasedCtx(), RUN, { costTokens: 3 })).resolves.toBe(false);
        expect(mockUpdate).toHaveBeenCalledWith(
            expect.objectContaining({ where: { id: RUN, leaseHolder: 'lease-mine' } }),
        );
    });

    it('rethrows a leased write when the row is gone, because a missing run is not a lost lease', async () => {
        mockUpdate.mockRejectedValue(NO_ROW);
        mockFindFirst.mockResolvedValue(null);

        await expect(updateRun(leasedCtx(), RUN, { costTokens: 3 })).rejects.toBe(NO_ROW);
    });

    it('rethrows a leased write when the row still names this worker', async () => {
        mockUpdate.mockRejectedValue(NO_ROW);
        mockFindFirst.mockResolvedValue({ status: 'RUNNING', errorMessage: null, leaseHolder: 'lease-mine' });

        await expect(updateRun(leasedCtx(), RUN, { costTokens: 3 })).rejects.toBe(NO_ROW);
    });
});

describe('isRunAborted', () => {
    it('is true for an operator-aborted row', async () => {
        mockFindFirst.mockResolvedValue({ status: 'ABORTED', errorMessage: 'x', leaseHolder: null });
        await expect(isRunAborted(personCtx(), RUN)).resolves.toBe(true);
    });

    it('is false for a running row read with no lease', async () => {
        mockFindFirst.mockResolvedValue({ status: 'RUNNING', errorMessage: null, leaseHolder: 'lease-theirs' });
        await expect(isRunAborted(personCtx(), RUN)).resolves.toBe(false);
    });

    it('is true for a running row whose lease this worker lost', async () => {
        mockFindFirst.mockResolvedValue({ status: 'RUNNING', errorMessage: null, leaseHolder: 'lease-theirs' });
        await expect(isRunAborted(leasedCtx(), RUN)).resolves.toBe(true);
    });

    it('is false for a missing row read with no lease', async () => {
        mockFindFirst.mockResolvedValue(null);
        await expect(isRunAborted(personCtx(), RUN)).resolves.toBe(false);
    });
});

describe('an operator abort that lands before a settlement', () => {
    it('stands over failRun, which writes no failure to the trail', async () => {
        rowAborted();
        await expect(failRun(personCtx(), RUN, 'step broke')).resolves.toBe('ABORTED');
        expect(mockAppendAudit).not.toHaveBeenCalled();
    });

    it('stands over a guard block, which counts no block', async () => {
        rowAborted();
        await expect(haltRunAtGuard(personCtx(), RUN, 'QUARANTINED', ['r1'])).resolves.toBe('ABORTED');
        expect(mockGuardBlock).not.toHaveBeenCalled();
        expect(mockAppendAudit).not.toHaveBeenCalled();
    });

    it('stands over a kill; the cap beside it is still counted, because the engine saw it', async () => {
        rowAborted();
        const out = await haltRunAtKill(
            personCtx(),
            RUN,
            { scope: 'TENANT', switchId: 'ks-1', engagedAt: new Date('2026-12-01T00:00:00Z') },
            'stopped by the workspace switch',
            { halt: HALT, observedFirst: 'CAP' },
        );
        expect(out).toBe('ABORTED');
        expect(mockCapHalt).toHaveBeenCalledWith({ cap: 'STEPS', source: 'POLICY_CARD' });
        expect(mockAppendAudit).not.toHaveBeenCalled();
    });

    it('stands over a cap halt, which counts no halt', async () => {
        rowAborted();
        await expect(haltRunAtCap(personCtx(), RUN, HALT, 4)).resolves.toBe('ABORTED');
        expect(mockCapHalt).not.toHaveBeenCalled();
        expect(mockAppendAudit).not.toHaveBeenCalled();
    });
});

describe('a settlement made for a credential', () => {
    it('failRun records the API key as the actor', async () => {
        await expect(failRun(keyCtx(), RUN, 'step broke')).resolves.toBe('FAILED');
        expect(mockAppendAudit).toHaveBeenCalledWith(
            expect.objectContaining({ actorType: 'API_KEY', action: 'WORKFLOW_RUN_FAILED' }),
        );
    });

    it('a guard block records the API key as the actor', async () => {
        await haltRunAtGuard(keyCtx(), RUN, 'FLAGGED', ['r1']);
        expect(mockAppendAudit).toHaveBeenCalledWith(
            expect.objectContaining({ actorType: 'API_KEY', action: 'WORKFLOW_RUN_GUARD_FLAGGED' }),
        );
    });

    it('a kill records the API key as the actor and names no cap when none latched', async () => {
        await haltRunAtKill(
            keyCtx(),
            RUN,
            { scope: 'AGENT', switchId: 'ks-2', engagedAt: new Date('2026-12-01T00:00:00Z') },
            'agent switch',
        );
        expect(mockCapHalt).not.toHaveBeenCalled();
        const entry = mockAppendAudit.mock.calls[0][0];
        expect(entry.actorType).toBe('API_KEY');
        expect(entry.detailsJson).toEqual(
            expect.objectContaining({ cap: null, capSource: null, capLimit: null, capUsed: null, observedFirst: null }),
        );
    });

    it('a cap halt records the key and the agent in its metadata', async () => {
        await expect(haltRunAtCap(keyCtx(), RUN, HALT, null)).resolves.toBe('FAILED');
        const entry = mockAppendAudit.mock.calls[0][0];
        expect(entry.actorType).toBe('API_KEY');
        expect(entry.metadataJson).toEqual({ apiKeyId: 'key-1', agentId: 'agent-1' });
        expect(entry.detailsJson.stepsNotRun).toBeNull();
    });

    it('a cap halt made by a person names neither a key nor an agent', async () => {
        await haltRunAtCap(personCtx(), RUN, HALT, 2);
        const entry = mockAppendAudit.mock.calls[0][0];
        expect(entry.actorType).toBe('USER');
        expect(entry.metadataJson).toEqual({ apiKeyId: null, agentId: null });
    });
});

describe('the guard settlement', () => {
    it('says no rule ids were recorded, names the engine, and stamps completion on a block', async () => {
        await expect(haltRunAtGuard(personCtx(), RUN, 'QUARANTINED', [], 'tool_runner')).resolves.toBe('ABORTED');
        const data = mockUpdate.mock.calls[0][0].data;
        expect(data.status).toBe('ABORTED');
        expect(data.completedAt).toBeInstanceOf(Date);
        expect(data.errorMessage).toBe(
            "tool_runner_run_guard_blocked: the content guard refused this run's traffic (no rule ids recorded). Nothing was committed.",
        );
        expect(mockGuardBlock).toHaveBeenCalledWith({ verdict: 'QUARANTINED' });
    });

    it('leaves a flagged run unfinished, awaiting a person', async () => {
        await expect(haltRunAtGuard(personCtx(), RUN, 'FLAGGED', [], 'managed_agents')).resolves.toBe(
            'AWAITING_APPROVAL',
        );
        const data = mockUpdate.mock.calls[0][0].data;
        expect(data).not.toHaveProperty('completedAt');
        expect(data.errorMessage).toBe(
            'managed_agents_run_guard_flagged: the content guard requires human review before this run may continue (no rule ids recorded).',
        );
    });
});

describe('an audit store that is down', () => {
    it('does not undo or fail any settlement', async () => {
        mockAppendAudit.mockRejectedValue(new Error('audit down'));

        await expect(failRun(personCtx(), RUN, 'x')).resolves.toBe('FAILED');
        await expect(haltRunAtGuard(personCtx(), RUN, 'QUARANTINED', ['r'])).resolves.toBe('ABORTED');
        await expect(
            haltRunAtKill(personCtx(), RUN, { scope: 'PLATFORM', switchId: 'k', engagedAt: new Date() }, 'r'),
        ).resolves.toBe('ABORTED');
        await expect(haltRunAtCap(personCtx(), RUN, HALT, 0)).resolves.toBe('FAILED');
        expect(mockUpdate).toHaveBeenCalledTimes(4);
    });
});
