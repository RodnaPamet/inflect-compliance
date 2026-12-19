/* eslint-disable @typescript-eslint/no-explicit-any -- standard
 * test-mock pattern; per-line typing has poor cost/benefit ratio. */

/**
 * Risk appetite: the arms the other suites leave out.
 *
 * `risk-appetite-branches.test.ts` covers the config CRUD, the checks and
 * the status badge; `breach-remediation-task.test.ts` covers the task's
 * claim. This file covers what is left: a category override's score cap,
 * the approved-terms comparison over empty limits and array overrides, the
 * approval's refusals when the caller's permissions were never resolved,
 * the approver's name falling back to the address, breaches named by
 * category alone, the category task's title, and a lost claim whose winner
 * is the caller's own task or cannot be read.
 */

const mockDb = {
    riskAppetiteConfig: {
        findFirst: jest.fn(),
        updateMany: jest.fn(),
    },
    riskAppetiteBreach: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
    },
    user: { findUnique: jest.fn() },
    tenant: { findUnique: jest.fn() },
    task: { delete: jest.fn() },
} as any;

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: any, fn: (db: any) => any) => fn(mockDb)),
}));

jest.mock('@/app-layer/events/audit', () => ({
    logEvent: jest.fn(),
}));

jest.mock('@/lib/cache/list-cache', () => ({
    bumpEntityCacheVersion: jest.fn(),
}));

jest.mock('@/app-layer/usecases/task', () => ({
    createTask: jest.fn(),
    addTaskLink: jest.fn(),
}));

import {
    approvedTermsChanged,
    approveAppetiteConfig,
    createBreachRemediationTask,
    detectBreaches,
    getAppetiteApproval,
    recordBreaches,
    resolveStaleBreaches,
    type ApprovedTerms,
} from '@/app-layer/usecases/risk-appetite';
import { createTask, addTaskLink } from '@/app-layer/usecases/task';
import { logEvent } from '@/app-layer/events/audit';
import { bumpEntityCacheVersion } from '@/lib/cache/list-cache';
import { makeRequestContext } from '../helpers/make-context';

const ownerCtx = makeRequestContext('OWNER', { userId: 'owner-1' });
const editorCtx = makeRequestContext('EDITOR');

beforeEach(() => {
    jest.clearAllMocks();
});

describe('detectBreaches: a category override', () => {
    it('caps the score of a risk in that category below the global cap', () => {
        const result = detectBreaches(
            {
                totalAleThreshold: null,
                singleRiskAleMax: 1_000,
                qualScoreMax: 20,
                categoryOverridesJson: { Cyber: { qualScoreMax: 10, singleAleMax: 100 } },
            },
            [
                { id: 'r-cyber', score: 15, category: 'Cyber', ale: 500 },
                { id: 'r-ops', score: 15, category: 'Ops', ale: 500 },
            ],
        );

        // The Cyber risk breaches both of its category's caps; the Ops risk
        // is judged by the global caps, which it is within.
        expect(result.breaches).toEqual([
            { type: 'SINGLE_RISK_ALE', riskId: 'r-cyber', threshold: 100, actual: 500 },
            { type: 'QUAL_SCORE', riskId: 'r-cyber', threshold: 10, actual: 15 },
        ]);
        expect(result.isWithinAppetite).toBe(false);
    });
});

describe('approvedTermsChanged', () => {
    const empty: ApprovedTerms = {
        appetiteStatement: null,
        totalAleThreshold: null,
        singleRiskAleMax: null,
        qualScoreMax: null,
        testedPercentile: 80,
        categoryOverridesJson: null,
    };

    it('reads a missing limit and an empty one as the same terms', () => {
        const missing = {
            appetiteStatement: undefined,
            totalAleThreshold: undefined,
            singleRiskAleMax: undefined,
            qualScoreMax: undefined,
            testedPercentile: 80,
            categoryOverridesJson: undefined,
        } as unknown as ApprovedTerms;

        expect(approvedTermsChanged(empty, missing)).toBe(false);
        expect(approvedTermsChanged(missing, empty)).toBe(false);
    });

    it('sees a limit set where there was none', () => {
        expect(approvedTermsChanged(empty, { ...empty, qualScoreMax: 12 })).toBe(true);
        expect(approvedTermsChanged({ ...empty, singleRiskAleMax: 5 }, empty)).toBe(true);
    });

    it('sees a change of the tested percentile', () => {
        expect(approvedTermsChanged(empty, { ...empty, testedPercentile: 95 })).toBe(true);
    });

    it('compares overrides by content, ignoring key order and absent keys', () => {
        const before = { ...empty, categoryOverridesJson: { Ops: { totalAleMax: 5, singleAleMax: 1, qualScoreMax: 9 } } };
        const after = {
            ...empty,
            categoryOverridesJson: { Ops: { qualScoreMax: 9, singleAleMax: 1, totalAleMax: 5, extra: undefined } },
        };
        expect(approvedTermsChanged(before, after)).toBe(false);
    });

    it('treats an override list in another order as a change', () => {
        const before = { ...empty, categoryOverridesJson: [{ Ops: 1 }, { Cyber: 2 }] };
        const same = { ...empty, categoryOverridesJson: [{ Ops: 1 }, { Cyber: 2 }] };
        const reordered = { ...empty, categoryOverridesJson: [{ Cyber: 2 }, { Ops: 1 }] };

        expect(approvedTermsChanged(before, same)).toBe(false);
        expect(approvedTermsChanged(before, reordered)).toBe(true);
    });
});

describe('approveAppetiteConfig: the refusals before any write', () => {
    const input = { configId: 'cfg-1', viewedUpdatedAt: '2026-11-01T00:00:00.000Z' };

    it.each([
        ['permissions that were never resolved', undefined],
        ['permissions with no admin section', { admin: undefined }],
    ])('refuses a caller with %s', async (_label, appPermissions) => {
        const ctx = { ...ownerCtx, appPermissions } as any;

        await expect(approveAppetiteConfig(ctx, input)).rejects.toMatchObject({
            status: 403,
            details: { reason: 'RISK_APPETITE_APPROVAL_IS_OWNER_TIER' },
        });
        expect(mockDb.riskAppetiteConfig.updateMany).not.toHaveBeenCalled();
    });

    it('reports a row that vanished between the stamp and the read back', async () => {
        mockDb.riskAppetiteConfig.updateMany.mockResolvedValue({ count: 1 });
        mockDb.riskAppetiteConfig.findFirst.mockResolvedValue(null);

        await expect(approveAppetiteConfig(ownerCtx, input)).rejects.toMatchObject({
            status: 404,
            message: 'There is no risk appetite to approve; save one first',
        });
        // The stamp landed, so its audit row was written before the read.
        expect((logEvent as jest.Mock).mock.calls[0][2].action).toBe('RISK_APPETITE_APPROVED');
    });
});

describe('getAppetiteApproval', () => {
    const approvedAt = new Date('2026-11-02T08:00:00Z');

    it('is null for no stored appetite, without reading anybody', async () => {
        await expect(getAppetiteApproval(ownerCtx, null)).resolves.toBeNull();
        expect(mockDb.user.findUnique).not.toHaveBeenCalled();
    });

    it('is null for a stamp time that names no approver', async () => {
        await expect(getAppetiteApproval(ownerCtx, { approvedAt, approvedByUserId: null })).resolves.toBeNull();
        expect(mockDb.user.findUnique).not.toHaveBeenCalled();
    });

    it.each([
        ['their address when they have no name', { name: null, email: 'ana@example.com' }, 'ana@example.com'],
        ['nobody when they have neither', { name: null, email: null }, null],
        ['nobody when their user row is gone', null, null],
    ])('names %s', async (_label, user, approverName) => {
        mockDb.user.findUnique.mockResolvedValue(user);

        await expect(
            getAppetiteApproval(ownerCtx, { approvedAt, approvedByUserId: 'u-ana' }),
        ).resolves.toEqual({ approvedAt: approvedAt.toISOString(), approverName });
        expect(mockDb.user.findUnique).toHaveBeenCalledWith({
            where: { id: 'u-ana' },
            select: { name: true, email: true },
        });
    });
});

describe('breaches named by category alone', () => {
    it('records a new category breach under its category, with no risk', async () => {
        mockDb.riskAppetiteBreach.findMany.mockResolvedValue([]);

        const created = await recordBreaches(editorCtx, [
            { type: 'CATEGORY_ALE', category: 'Cyber', threshold: 100, actual: 250 },
        ]);

        expect(created).toBe(1);
        expect(mockDb.riskAppetiteBreach.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ breachType: 'CATEGORY_ALE', riskId: null, category: 'Cyber' }),
        });
    });

    it('keeps open the breaches still active, matching each by risk or category', async () => {
        mockDb.riskAppetiteBreach.findMany.mockResolvedValue([
            { id: 'b-portfolio', breachType: 'PORTFOLIO_ALE', riskId: null, category: null },
            { id: 'b-cyber', breachType: 'CATEGORY_ALE', riskId: null, category: 'Cyber' },
            { id: 'b-risk', breachType: 'SINGLE_RISK_ALE', riskId: 'r-1', category: null },
            { id: 'b-ops', breachType: 'CATEGORY_ALE', riskId: null, category: 'Ops' },
        ]);

        const resolved = await resolveStaleBreaches(editorCtx, [
            { type: 'PORTFOLIO_ALE', threshold: 1, actual: 2 },
            { type: 'CATEGORY_ALE', category: 'Cyber', threshold: 1, actual: 2 },
            { type: 'SINGLE_RISK_ALE', riskId: 'r-1', threshold: 1, actual: 2 },
        ]);

        expect(resolved).toBe(1);
        expect(mockDb.riskAppetiteBreach.update).toHaveBeenCalledTimes(1);
        expect(mockDb.riskAppetiteBreach.update).toHaveBeenCalledWith({
            where: { id: 'b-ops' },
            data: { resolvedAt: expect.any(Date) },
        });
    });
});

describe('createBreachRemediationTask', () => {
    const breach = (over: Record<string, unknown> = {}) => ({
        id: 'br-1',
        tenantId: editorCtx.tenantId,
        breachType: 'CATEGORY_ALE',
        riskId: null,
        category: 'Cyber',
        thresholdValue: 400_000,
        actualValue: 1_250_000,
        detectedAt: new Date('2026-06-01T00:00:00Z'),
        resolvedAt: null,
        remediationTaskId: null,
        ...over,
    });

    beforeEach(() => {
        mockDb.tenant.findUnique.mockResolvedValue({ currencySymbol: '$' });
        (createTask as jest.Mock).mockResolvedValue({ id: 'task-9' });
    });

    it.each([
        ['its category', 'Cyber', 'Bring Cyber ALE back within appetite ($1.3M over the $400K ceiling)'],
        ['"category" when the breach names none', null, 'Bring category ALE back within appetite ($1.3M over the $400K ceiling)'],
    ])('titles a category breach with %s, in the tenant currency', async (_label, category, title) => {
        mockDb.riskAppetiteBreach.findFirst.mockResolvedValue(breach({ category }));
        mockDb.riskAppetiteBreach.updateMany.mockResolvedValue({ count: 1 });

        await expect(createBreachRemediationTask(editorCtx, 'br-1')).resolves.toEqual({
            taskId: 'task-9',
            created: true,
        });
        expect((createTask as jest.Mock).mock.calls[0][1].title).toBe(title);
        // A category breach names no risk, so the task is linked to none.
        expect(addTaskLink).not.toHaveBeenCalled();
    });

    it('deletes nothing when the claim it lost names its own task', async () => {
        mockDb.riskAppetiteBreach.findFirst
            .mockResolvedValueOnce(breach())
            .mockResolvedValueOnce({ remediationTaskId: 'task-9' });
        mockDb.riskAppetiteBreach.updateMany.mockResolvedValue({ count: 0 });

        await expect(createBreachRemediationTask(editorCtx, 'br-1')).resolves.toEqual({
            taskId: 'task-9',
            created: false,
        });
        expect(mockDb.task.delete).not.toHaveBeenCalled();
        expect(bumpEntityCacheVersion).not.toHaveBeenCalled();
        expect(logEvent).not.toHaveBeenCalled();
    });

    it('keeps its own task when the breach cannot be read after a lost claim', async () => {
        mockDb.riskAppetiteBreach.findFirst
            .mockResolvedValueOnce(breach())
            .mockResolvedValueOnce(null);
        mockDb.riskAppetiteBreach.updateMany.mockResolvedValue({ count: 0 });

        await expect(createBreachRemediationTask(editorCtx, 'br-1')).resolves.toEqual({
            taskId: 'task-9',
            created: false,
        });
        expect(mockDb.task.delete).not.toHaveBeenCalled();
        expect(logEvent).not.toHaveBeenCalled();
    });
});
