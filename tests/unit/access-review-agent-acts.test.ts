/**
 * The acts on an AGENT access review, read one refusal at a time.
 *
 * `access-review-agent.ts` decides a campaign's subjects, narrowings, spending
 * withdrawals and samples, and closes it. Every act refuses in a stated order
 * (not found, not an AGENT campaign, closed, not the reviewer, the agent's
 * owner, …), and the integration suites walk the happy paths. These tests hold
 * each refusal and each fork of the effects: which audit rows are written,
 * which status the campaign moves to, and what the background preparation
 * reports to the page.
 */
import { makeRequestContext } from '../helpers/make-context';
import type { RequestContext } from '@/app-layer/types';

const mockDb = {
    accessReview: { findFirst: jest.fn(), updateMany: jest.fn() },
    accessReviewConnectedDecision: { findFirst: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
    accessReviewAgentNarrowing: { findFirst: jest.fn(), count: jest.fn(), updateMany: jest.fn() },
    accessReviewAgentSpendingWithdrawal: {
        findFirst: jest.fn(), count: jest.fn(), updateMany: jest.fn(), create: jest.fn(),
    },
    accessReviewAgentPack: { count: jest.fn(), findMany: jest.fn() },
    accessReviewDecisionSampleAudit: { findFirst: jest.fn(), updateMany: jest.fn() },
    registeredAgent: { findFirst: jest.fn() },
};
const mockRunInTenantContext = jest.fn(async (_ctx: unknown, fn: (db: typeof mockDb) => unknown) => fn(mockDb));
const mockAppend = jest.fn();
const mockLogEvent = jest.fn();
const mockWarn = jest.fn();
const mockFindTenantJob = jest.fn();
const mockSetReviewStatus = jest.fn();
const mockRevokeGrant = jest.fn();
const mockWithdraw = jest.fn();
const mockAuditWithdrawal = jest.fn();
const mockRecordMetric = jest.fn();
const mockBuildSystemCtx = jest.fn();

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: (ctx: unknown, fn: (db: unknown) => unknown) => mockRunInTenantContext(ctx, fn as never),
}));
jest.mock('@/lib/audit', () => {
    const { strictMock } = jest.requireActual('../helpers/strict-mock');
    return strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntry: (entry: unknown) => mockAppend(entry),
    });
});
jest.mock('@/app-layer/events/audit', () => ({ logEvent: (...a: unknown[]) => mockLogEvent(...a) }));
jest.mock('@/lib/observability/logger', () => ({
    logger: { info: jest.fn(), warn: (...a: unknown[]) => mockWarn(...a), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@/app-layer/jobs/tenant-job-lookup', () => ({
    findTenantJob: (...a: unknown[]) => mockFindTenantJob(...a),
}));
jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn() }));
jest.mock('@/app-layer/usecases/workflow-runs', () => ({ startWorkflowRun: jest.fn() }));
jest.mock('@/app-layer/repositories/AccessReviewRepository', () => ({
    AccessReviewRepository: { setReviewStatus: (...a: unknown[]) => mockSetReviewStatus(...a) },
}));
jest.mock('@/app-layer/repositories/RegisteredAgentToolRepository', () => ({
    RegisteredAgentToolRepository: { revokeGrant: (...a: unknown[]) => mockRevokeGrant(...a) },
}));
jest.mock('@/app-layer/usecases/agent-spending-authority', () => ({
    withdrawSpendingAuthorityForRecertificationInTx: (...a: unknown[]) => mockWithdraw(...a),
    auditRecertificationWithdrawal: (...a: unknown[]) => mockAuditWithdrawal(...a),
}));
jest.mock('@/lib/observability/integration-metrics', () => ({
    recordAgentRecertPackPreparation: (...a: unknown[]) => mockRecordMetric(...a),
}));
jest.mock('@/app-layer/context-system', () => ({
    buildTenantSystemJobContext: (...a: unknown[]) => mockBuildSystemCtx(...a),
}));

import {
    closeAgentAccessReview,
    confirmAgentHasNoPaymentAbility,
    decideAgentNarrowing,
    decideAgentSpendingWithdrawal,
    getAgentReviewPacks,
    prepareAgentReviewPacksForRequester,
    readAgentPackPreparation,
    recordAgentDecisionSampleOutcome,
    requestAgentReviewPacks,
    submitAgentDecision,
} from '@/app-layer/usecases/access-review-agent';
import { getPermissionsForRole } from '@/lib/permissions';

const NOW = new Date('2026-12-01T10:00:00Z');

/** A reviewer: the campaign names them, and they hold no admin tier. */
const reviewer = (): RequestContext => makeRequestContext('READER', { userId: 'reviewer-1' });
/** A tenant admin who is not the campaign's reviewer. */
const admin = (overrides: Partial<RequestContext> = {}): RequestContext =>
    makeRequestContext('ADMIN', { userId: 'admin-1', ...overrides });
/** Somebody who is neither the reviewer nor an admin. */
const bystander = (): RequestContext => makeRequestContext('READER', { userId: 'someone-else' });

function campaign(overrides: Record<string, unknown> = {}) {
    return { id: 'ar-1', name: 'Q4 agents', scope: 'AGENT', reviewerUserId: 'reviewer-1', status: 'OPEN', deletedAt: null, ...overrides };
}

beforeEach(() => {
    jest.clearAllMocks();
    for (const model of Object.values(mockDb)) {
        for (const fn of Object.values(model)) (fn as jest.Mock).mockReset();
    }
    mockRunInTenantContext.mockImplementation(async (_ctx, fn) => fn(mockDb));
    mockAppend.mockResolvedValue(undefined);
    mockLogEvent.mockResolvedValue(undefined);
    mockSetReviewStatus.mockResolvedValue(undefined);
    mockDb.registeredAgent.findFirst.mockResolvedValue({ ownerUserId: 'owner-1' });
});

// ── Subject decisions ───────────────────────────────────────────────────

describe('submitAgentDecision', () => {
    function subject(overrides: Record<string, unknown> = {}) {
        return {
            id: 'dec-1', decision: null, subjectAgentId: 'agent-1', subjectOwnerUserId: 'owner-1',
            accessReview: campaign(), agentPack: { id: 'pack-1' }, ...overrides,
        };
    }

    it('reads a missing decision, or one in a deleted campaign, as not found', async () => {
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValueOnce(null);
        await expect(submitAgentDecision(reviewer(), 'dec-1', { decision: 'CONFIRM' }, NOW)).rejects.toThrow('Decision not found.');
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValueOnce(subject({ accessReview: campaign({ deletedAt: NOW }) }));
        await expect(submitAgentDecision(reviewer(), 'dec-1', { decision: 'CONFIRM' }, NOW)).rejects.toThrow('Decision not found.');
    });

    it('refuses a subject of another kind of campaign, and one in a closed campaign', async () => {
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValueOnce(subject({ accessReview: campaign({ scope: 'CONNECTED' }) }));
        await expect(submitAgentDecision(reviewer(), 'dec-1', { decision: 'CONFIRM' }, NOW)).rejects.toThrow(/^NOT_AN_AGENT_CAMPAIGN: /);
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValueOnce(subject({ accessReview: campaign({ status: 'CLOSED' }) }));
        await expect(submitAgentDecision(reviewer(), 'dec-1', { decision: 'CONFIRM' }, NOW)).rejects.toThrow(/^CAMPAIGN_CLOSED: /);
    });

    it('refuses somebody who is neither the reviewer nor an admin', async () => {
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValueOnce(subject());
        await expect(submitAgentDecision(bystander(), 'dec-1', { decision: 'CONFIRM' }, NOW))
            .rejects.toThrow('Only the assigned reviewer (or a tenant admin) may decide an agent subject.');
        expect(mockDb.accessReviewConnectedDecision.updateMany).not.toHaveBeenCalled();
    });

    it('refuses the agent’s frozen owner with an AUTHZ_DENIED row, before any other check', async () => {
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValueOnce(subject({ subjectOwnerUserId: 'reviewer-1', agentPack: null }));
        await expect(submitAgentDecision(reviewer(), 'dec-1', { decision: 'CONFIRM' }, NOW)).rejects.toThrow('agent_owner_cannot_decide');
        expect(mockAppend).toHaveBeenCalledWith(expect.objectContaining({
            entity: 'AccessReviewConnectedDecision',
            entityId: 'dec-1',
            action: 'AUTHZ_DENIED',
            actorType: 'USER',
            detailsJson: { category: 'access', event: 'authz_denied', reason: 'agent_owner_cannot_decide' },
        }));
        // The frozen owner answers it alone: no read of the register.
        expect(mockDb.registeredAgent.findFirst).not.toHaveBeenCalled();
    });

    it('refuses the agent’s CURRENT owner too, and a key acting for them is recorded as a key', async () => {
        mockDb.registeredAgent.findFirst.mockResolvedValueOnce({ ownerUserId: 'admin-1' });
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValueOnce(subject());
        // The audit row failing must not turn the refusal into a fault.
        mockAppend.mockRejectedValueOnce(new Error('audit store down'));
        await expect(submitAgentDecision(admin({ apiKeyId: 'key-1' }), 'dec-1', { decision: 'CONFIRM' }, NOW))
            .rejects.toThrow('agent_owner_cannot_decide');
        expect(mockDb.registeredAgent.findFirst).toHaveBeenCalledWith({
            where: { id: 'agent-1', tenantId: 'tenant-1' },
            select: { ownerUserId: true },
        });
        expect(mockAppend).toHaveBeenCalledWith(expect.objectContaining({ actorType: 'API_KEY' }));
    });

    it('asks for the pack, then for every narrowing and withdrawal, before a verdict', async () => {
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValue(subject({ agentPack: null }));
        await expect(submitAgentDecision(reviewer(), 'dec-1', { decision: 'CONFIRM' }, NOW)).rejects.toThrow(/^PACKS_NOT_PREPARED: /);

        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValue(subject());
        mockDb.accessReviewAgentNarrowing.count.mockResolvedValueOnce(2);
        await expect(submitAgentDecision(reviewer(), 'dec-1', { decision: 'CONFIRM' }, NOW))
            .rejects.toThrow('NARROWINGS_PENDING: 2 narrowing(s) of this agent are still undecided');

        mockDb.accessReviewAgentNarrowing.count.mockResolvedValueOnce(0);
        mockDb.accessReviewAgentSpendingWithdrawal.count.mockResolvedValueOnce(1);
        await expect(submitAgentDecision(reviewer(), 'dec-1', { decision: 'CONFIRM' }, NOW))
            .rejects.toThrow('WITHDRAWALS_PENDING: 1 spending withdrawal(s) of this agent are still undecided');
        expect(mockDb.accessReviewConnectedDecision.updateMany).not.toHaveBeenCalled();
    });

    it('records a verdict once: a second one finds it decided', async () => {
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValue(subject());
        mockDb.accessReviewAgentNarrowing.count.mockResolvedValue(0);
        mockDb.accessReviewAgentSpendingWithdrawal.count.mockResolvedValue(0);
        mockDb.accessReviewConnectedDecision.updateMany.mockResolvedValueOnce({ count: 0 });
        await expect(submitAgentDecision(reviewer(), 'dec-1', { decision: 'CONFIRM' }, NOW)).rejects.toThrow(/^ALREADY_DECIDED: /);
        expect(mockLogEvent).not.toHaveBeenCalled();
    });

    it('records the verdict with cleaned notes and moves an OPEN campaign into review', async () => {
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValue(subject());
        mockDb.accessReviewAgentNarrowing.count.mockResolvedValue(0);
        mockDb.accessReviewAgentSpendingWithdrawal.count.mockResolvedValue(0);
        mockDb.accessReviewConnectedDecision.updateMany.mockResolvedValue({ count: 1 });

        const out = await submitAgentDecision(reviewer(), 'dec-1', { decision: 'REVOKE', notes: 'Unused <b>tool</b>' }, NOW);

        expect(out).toEqual({ decisionId: 'dec-1', decision: 'REVOKE' });
        const update = mockDb.accessReviewConnectedDecision.updateMany.mock.calls[0][0];
        expect(update.where).toEqual({ id: 'dec-1', tenantId: 'tenant-1', decision: null });
        expect(update.data).toEqual(expect.objectContaining({ decision: 'REVOKE', decidedAt: NOW, decidedByUserId: 'reviewer-1' }));
        expect(update.data.notes).not.toContain('<b>');
        expect(mockSetReviewStatus).toHaveBeenCalledWith(mockDb, expect.anything(), 'ar-1', 'IN_REVIEW');
        expect(mockLogEvent.mock.calls[0][2].detailsJson.after).toEqual(expect.objectContaining({ decision: 'REVOKE', hasNotes: true }));
    });

    it('leaves a campaign already in review where it is, and stores no notes when none were given', async () => {
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValue(
            subject({ subjectAgentId: null, accessReview: campaign({ status: 'IN_REVIEW' }) }),
        );
        mockDb.accessReviewAgentNarrowing.count.mockResolvedValue(0);
        mockDb.accessReviewAgentSpendingWithdrawal.count.mockResolvedValue(0);
        mockDb.accessReviewConnectedDecision.updateMany.mockResolvedValue({ count: 1 });

        // An admin decides on the reviewer's behalf.
        await submitAgentDecision(admin(), 'dec-1', { decision: 'CONFIRM' }, NOW);

        expect(mockDb.accessReviewConnectedDecision.updateMany.mock.calls[0][0].data.notes).toBeNull();
        expect(mockSetReviewStatus).not.toHaveBeenCalled();
        // No agent on the subject: the current-owner read is not made.
        expect(mockDb.registeredAgent.findFirst).not.toHaveBeenCalled();
        expect(mockLogEvent.mock.calls[0][2].detailsJson.after.hasNotes).toBe(false);
    });
});

// ── Narrowings ──────────────────────────────────────────────────────────

describe('decideAgentNarrowing', () => {
    function narrowing(overrides: Record<string, unknown> = {}) {
        return {
            id: 'nar-1', outcome: 'PENDING', agentId: 'agent-1', grantId: 'grant-1', toolName: 'list_controls',
            decisionId: 'dec-1', subjectOwnerUserId: 'owner-1', accessReview: campaign(), ...overrides,
        };
    }

    it('refuses in order: not found, not an agent campaign, closed, not the reviewer', async () => {
        mockDb.accessReviewAgentNarrowing.findFirst.mockResolvedValueOnce(null);
        await expect(decideAgentNarrowing(reviewer(), 'ar-1', 'nar-1', { outcome: 'ACCEPT' }, NOW)).rejects.toThrow('Narrowing not found.');
        mockDb.accessReviewAgentNarrowing.findFirst.mockResolvedValueOnce(narrowing({ accessReview: campaign({ deletedAt: NOW }) }));
        await expect(decideAgentNarrowing(reviewer(), 'ar-1', 'nar-1', { outcome: 'ACCEPT' }, NOW)).rejects.toThrow('Narrowing not found.');
        mockDb.accessReviewAgentNarrowing.findFirst.mockResolvedValueOnce(narrowing({ accessReview: campaign({ scope: 'MEMBERS' }) }));
        await expect(decideAgentNarrowing(reviewer(), 'ar-1', 'nar-1', { outcome: 'ACCEPT' }, NOW)).rejects.toThrow(/^NOT_AN_AGENT_CAMPAIGN: /);
        mockDb.accessReviewAgentNarrowing.findFirst.mockResolvedValueOnce(narrowing({ accessReview: campaign({ status: 'CLOSED' }) }));
        await expect(decideAgentNarrowing(reviewer(), 'ar-1', 'nar-1', { outcome: 'ACCEPT' }, NOW)).rejects.toThrow(/^CAMPAIGN_CLOSED: /);
        mockDb.accessReviewAgentNarrowing.findFirst.mockResolvedValueOnce(narrowing());
        await expect(decideAgentNarrowing(bystander(), 'ar-1', 'nar-1', { outcome: 'ACCEPT' }, NOW))
            .rejects.toThrow('Only the assigned reviewer (or a tenant admin) may decide a narrowing.');
        expect(mockDb.accessReviewAgentNarrowing.updateMany).not.toHaveBeenCalled();
    });

    it('refuses the agent’s owner with an AUTHZ_DENIED row naming the narrowing', async () => {
        mockDb.accessReviewAgentNarrowing.findFirst.mockResolvedValueOnce(narrowing({ subjectOwnerUserId: 'reviewer-1' }));
        await expect(decideAgentNarrowing(reviewer(), 'ar-1', 'nar-1', { outcome: 'ACCEPT' }, NOW)).rejects.toThrow('agent_owner_cannot_decide');
        expect(mockAppend).toHaveBeenCalledWith(expect.objectContaining({ entity: 'AccessReviewAgentNarrowing', entityId: 'nar-1' }));
        expect(mockRevokeGrant).not.toHaveBeenCalled();
    });

    it('decides a narrowing once', async () => {
        mockDb.accessReviewAgentNarrowing.findFirst.mockResolvedValueOnce(narrowing());
        mockDb.accessReviewAgentNarrowing.updateMany.mockResolvedValueOnce({ count: 0 });
        await expect(decideAgentNarrowing(reviewer(), 'ar-1', 'nar-1', { outcome: 'ACCEPT' }, NOW)).rejects.toThrow(/^ALREADY_DECIDED: /);
        expect(mockRevokeGrant).not.toHaveBeenCalled();
    });

    it('a rejection touches no grant and writes only its own row', async () => {
        mockDb.accessReviewAgentNarrowing.findFirst.mockResolvedValueOnce(narrowing({ accessReview: campaign({ status: 'IN_REVIEW' }) }));
        mockDb.accessReviewAgentNarrowing.updateMany.mockResolvedValueOnce({ count: 1 });

        const out = await decideAgentNarrowing(reviewer(), 'ar-1', 'nar-1', { outcome: 'REJECT' }, NOW);

        expect(out).toEqual({ narrowingId: 'nar-1', outcome: 'REJECTED', executionResult: null });
        expect(mockRevokeGrant).not.toHaveBeenCalled();
        expect(mockDb.accessReviewAgentNarrowing.updateMany).toHaveBeenCalledTimes(1);
        expect(mockSetReviewStatus).not.toHaveBeenCalled();
        expect(mockLogEvent.mock.calls.map((c) => c[2].action)).toEqual(['ACCESS_REVIEW_AGENT_NARROWING_DECIDED']);
    });

    it('an acceptance deletes the grant and writes the standard revoke row first', async () => {
        mockDb.accessReviewAgentNarrowing.findFirst.mockResolvedValueOnce(narrowing());
        mockDb.accessReviewAgentNarrowing.updateMany.mockResolvedValue({ count: 1 });
        mockRevokeGrant.mockResolvedValueOnce(1);

        const out = await decideAgentNarrowing(reviewer(), 'ar-1', 'nar-1', { outcome: 'ACCEPT' }, NOW);

        expect(out.executionResult).toBe('GRANT_DELETED');
        expect(mockRevokeGrant).toHaveBeenCalledWith(mockDb, expect.anything(), {
            grantId: 'grant-1', agentId: 'agent-1', toolName: 'list_controls',
        });
        expect(mockDb.accessReviewAgentNarrowing.updateMany).toHaveBeenLastCalledWith({
            where: { id: 'nar-1', tenantId: 'tenant-1', executedAt: null },
            data: { executedAt: NOW, executionResult: 'GRANT_DELETED' },
        });
        expect(mockSetReviewStatus).toHaveBeenCalledWith(mockDb, expect.anything(), 'ar-1', 'IN_REVIEW');
        expect(mockLogEvent.mock.calls.map((c) => c[2].action)).toEqual([
            'AGENT_TOOL_REVOKED',
            'ACCESS_REVIEW_AGENT_NARROWING_DECIDED',
        ]);
    });

    it('an acceptance over a grant already gone says so, and writes no revoke row', async () => {
        mockDb.accessReviewAgentNarrowing.findFirst.mockResolvedValueOnce(narrowing());
        mockDb.accessReviewAgentNarrowing.updateMany.mockResolvedValue({ count: 1 });
        mockRevokeGrant.mockResolvedValueOnce(0);

        const out = await decideAgentNarrowing(admin(), 'ar-1', 'nar-1', { outcome: 'ACCEPT' }, NOW);

        expect(out.executionResult).toBe('GRANT_ALREADY_ABSENT');
        expect(mockLogEvent.mock.calls.map((c) => c[2].action)).toEqual(['ACCESS_REVIEW_AGENT_NARROWING_DECIDED']);
    });
});

// ── Spending withdrawals ────────────────────────────────────────────────

describe('decideAgentSpendingWithdrawal', () => {
    function withdrawal(overrides: Record<string, unknown> = {}) {
        return {
            id: 'wd-1', outcome: 'PENDING', agentId: 'agent-1', rail: 'AGENT_PAY_TOKEN', declaredAt: NOW,
            grounds: ['ENVELOPE_EXPIRED'], decisionId: 'dec-1', subjectOwnerUserId: 'owner-1',
            accessReview: campaign(), ...overrides,
        };
    }

    it('refuses in order: not found, not an agent campaign, closed, not the reviewer, the owner', async () => {
        mockDb.accessReviewAgentSpendingWithdrawal.findFirst.mockResolvedValueOnce(null);
        await expect(decideAgentSpendingWithdrawal(reviewer(), 'ar-1', 'wd-1', { outcome: 'ACCEPT' }, NOW)).rejects.toThrow('Withdrawal not found.');
        mockDb.accessReviewAgentSpendingWithdrawal.findFirst.mockResolvedValueOnce(withdrawal({ accessReview: campaign({ deletedAt: NOW }) }));
        await expect(decideAgentSpendingWithdrawal(reviewer(), 'ar-1', 'wd-1', { outcome: 'ACCEPT' }, NOW)).rejects.toThrow('Withdrawal not found.');
        mockDb.accessReviewAgentSpendingWithdrawal.findFirst.mockResolvedValueOnce(withdrawal({ accessReview: campaign({ scope: 'LEGACY_APP' }) }));
        await expect(decideAgentSpendingWithdrawal(reviewer(), 'ar-1', 'wd-1', { outcome: 'ACCEPT' }, NOW)).rejects.toThrow(/^NOT_AN_AGENT_CAMPAIGN: /);
        mockDb.accessReviewAgentSpendingWithdrawal.findFirst.mockResolvedValueOnce(withdrawal({ accessReview: campaign({ status: 'CLOSED' }) }));
        await expect(decideAgentSpendingWithdrawal(reviewer(), 'ar-1', 'wd-1', { outcome: 'ACCEPT' }, NOW)).rejects.toThrow(/^CAMPAIGN_CLOSED: /);
        mockDb.accessReviewAgentSpendingWithdrawal.findFirst.mockResolvedValueOnce(withdrawal());
        await expect(decideAgentSpendingWithdrawal(bystander(), 'ar-1', 'wd-1', { outcome: 'ACCEPT' }, NOW))
            .rejects.toThrow('Only the assigned reviewer (or a tenant admin) may decide a spending withdrawal.');
        mockDb.accessReviewAgentSpendingWithdrawal.findFirst.mockResolvedValueOnce(withdrawal({ subjectOwnerUserId: 'reviewer-1' }));
        await expect(decideAgentSpendingWithdrawal(reviewer(), 'ar-1', 'wd-1', { outcome: 'ACCEPT' }, NOW)).rejects.toThrow('agent_owner_cannot_decide');
        expect(mockAppend).toHaveBeenCalledWith(expect.objectContaining({ entity: 'AccessReviewAgentSpendingWithdrawal', entityId: 'wd-1' }));
        expect(mockWithdraw).not.toHaveBeenCalled();
    });

    it('decides a withdrawal once', async () => {
        mockDb.accessReviewAgentSpendingWithdrawal.findFirst.mockResolvedValueOnce(withdrawal());
        mockDb.accessReviewAgentSpendingWithdrawal.updateMany.mockResolvedValueOnce({ count: 0 });
        await expect(decideAgentSpendingWithdrawal(reviewer(), 'ar-1', 'wd-1', { outcome: 'REJECT' }, NOW)).rejects.toThrow(/^ALREADY_DECIDED: /);
    });

    it('a rejection changes nothing on the register', async () => {
        mockDb.accessReviewAgentSpendingWithdrawal.findFirst.mockResolvedValueOnce(withdrawal({ accessReview: campaign({ status: 'IN_REVIEW' }) }));
        mockDb.accessReviewAgentSpendingWithdrawal.updateMany.mockResolvedValueOnce({ count: 1 });

        const out = await decideAgentSpendingWithdrawal(reviewer(), 'ar-1', 'wd-1', { outcome: 'REJECT' }, NOW);

        expect(out).toEqual({ withdrawalId: 'wd-1', outcome: 'REJECTED', executionResult: null, ownerTaskId: null });
        expect(mockWithdraw).not.toHaveBeenCalled();
        expect(mockAuditWithdrawal).not.toHaveBeenCalled();
        expect(mockSetReviewStatus).not.toHaveBeenCalled();
        expect(mockLogEvent.mock.calls[0][2].detailsJson.after).toEqual(expect.objectContaining({
            outcome: 'REJECTED', executionResult: null, ownerTaskId: null,
        }));
    });

    it('an acceptance withdraws the declaration the pack described and stamps what it did', async () => {
        mockDb.accessReviewAgentSpendingWithdrawal.findFirst.mockResolvedValueOnce(withdrawal());
        mockDb.accessReviewAgentSpendingWithdrawal.updateMany.mockResolvedValue({ count: 1 });
        const carried = { executionResult: 'WITHDRAWN', ownerTaskId: 'task-9' };
        mockWithdraw.mockResolvedValueOnce(carried);

        const out = await decideAgentSpendingWithdrawal(reviewer(), 'ar-1', 'wd-1', { outcome: 'ACCEPT' }, NOW);

        expect(mockWithdraw).toHaveBeenCalledWith(mockDb, expect.anything(), {
            agentId: 'agent-1', rail: 'AGENT_PAY_TOKEN', declaredAt: NOW, accessReviewId: 'ar-1', accessReviewName: 'Q4 agents',
        }, NOW);
        expect(mockDb.accessReviewAgentSpendingWithdrawal.updateMany).toHaveBeenLastCalledWith({
            where: { id: 'wd-1', tenantId: 'tenant-1', executedAt: null },
            data: { executedAt: NOW, executionResult: 'WITHDRAWN', ownerTaskId: 'task-9' },
        });
        expect(mockAuditWithdrawal).toHaveBeenCalledWith(mockDb, expect.anything(), carried, { accessReviewId: 'ar-1', withdrawalId: 'wd-1' });
        expect(mockSetReviewStatus).toHaveBeenCalledWith(mockDb, expect.anything(), 'ar-1', 'IN_REVIEW');
        expect(out).toEqual({ withdrawalId: 'wd-1', outcome: 'ACCEPTED', executionResult: 'WITHDRAWN', ownerTaskId: 'task-9' });
    });
});

describe('confirmAgentHasNoPaymentAbility', () => {
    const envelope = (overrides: Record<string, unknown> = {}) => ({
        rail: 'AGENT_PAY_TOKEN',
        status: 'REVIEWED',
        unreviewed: false,
        perTransactionLimitMinor: '5000',
        periodBudgetMinor: '20000',
        budgetPeriod: 'MONTH',
        currency: 'EUR',
        merchantDomainCount: 1,
        merchantCategoryCodeCount: 0,
        merchantScopeUnrestricted: false,
        declaredAt: '2026-10-01T00:00:00.000Z',
        expiresAt: '2027-01-01T00:00:00.000Z',
        expiredAtWindowEnd: false,
        tokenRequestor: 'requestor-1',
        consentedByUserId: 'owner-1',
        declaredByUserId: 'owner-1',
        reviewedByUserId: 'admin-1',
        reviewedAt: '2026-10-02T00:00:00.000Z',
        suspensionRequestedAt: null,
        withdrawnAt: null,
        ...overrides,
    });
    function subject(overrides: Record<string, unknown> = {}) {
        return {
            id: 'dec-1', decision: null, subjectAgentId: 'agent-1', subjectOwnerUserId: 'owner-1',
            accessReview: campaign(),
            agentPack: { id: 'pack-1', sectionsJson: { spendingAuthority: [envelope()] } },
            ...overrides,
        };
    }
    const input = { decisionId: 'dec-1', rail: 'AGENT_PAY_TOKEN' };

    it('refuses in order: not found, not an agent campaign, closed, not the reviewer, the owner', async () => {
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValueOnce(null);
        await expect(confirmAgentHasNoPaymentAbility(reviewer(), 'ar-1', input)).rejects.toThrow('Decision not found.');
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValueOnce(subject({ accessReview: campaign({ deletedAt: NOW }) }));
        await expect(confirmAgentHasNoPaymentAbility(reviewer(), 'ar-1', input)).rejects.toThrow('Decision not found.');
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValueOnce(subject({ accessReview: campaign({ scope: 'CONNECTED' }) }));
        await expect(confirmAgentHasNoPaymentAbility(reviewer(), 'ar-1', input)).rejects.toThrow(/^NOT_AN_AGENT_CAMPAIGN: /);
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValueOnce(subject({ accessReview: campaign({ status: 'CLOSED' }) }));
        await expect(confirmAgentHasNoPaymentAbility(reviewer(), 'ar-1', input)).rejects.toThrow(/^CAMPAIGN_CLOSED: /);
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValueOnce(subject());
        await expect(confirmAgentHasNoPaymentAbility(bystander(), 'ar-1', input))
            .rejects.toThrow('Only the assigned reviewer (or a tenant admin) may confirm an agent cannot pay.');
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValueOnce(subject({ subjectOwnerUserId: 'reviewer-1' }));
        await expect(confirmAgentHasNoPaymentAbility(reviewer(), 'ar-1', input)).rejects.toThrow('agent_owner_cannot_confirm_no_payment_ability');
        expect(mockDb.accessReviewAgentSpendingWithdrawal.create).not.toHaveBeenCalled();
    });

    it('refuses a subject with no pack, a decided subject, and a subject with no frozen owner', async () => {
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValueOnce(subject({ agentPack: null }));
        await expect(confirmAgentHasNoPaymentAbility(reviewer(), 'ar-1', input)).rejects.toThrow(/^PACKS_NOT_PREPARED: /);
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValueOnce(subject({ subjectAgentId: null }));
        await expect(confirmAgentHasNoPaymentAbility(reviewer(), 'ar-1', input)).rejects.toThrow(/^PACKS_NOT_PREPARED: /);
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValueOnce(subject({ decision: 'CONFIRM' }));
        await expect(confirmAgentHasNoPaymentAbility(reviewer(), 'ar-1', input)).rejects.toThrow(/^SUBJECT_DECIDED: /);
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValueOnce(subject({ subjectOwnerUserId: null }));
        await expect(confirmAgentHasNoPaymentAbility(reviewer(), 'ar-1', input)).rejects.toThrow('an agent subject has no frozen owner');
    });

    it('names the envelope as the pack described it, and only one that was not already withdrawn', async () => {
        // A pack whose section does not read describes no envelope.
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValueOnce(
            subject({ agentPack: { id: 'pack-1', sectionsJson: { spendingAuthority: 'not a list' } } }),
        );
        await expect(confirmAgentHasNoPaymentAbility(reviewer(), 'ar-1', input))
            .rejects.toThrow('ENVELOPE_NOT_IN_PACK: the pack describes no AGENT_PAY_TOKEN spending authority');
        // A pack that read none at all.
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValueOnce(subject({ agentPack: { id: 'pack-1', sectionsJson: {} } }));
        await expect(confirmAgentHasNoPaymentAbility(reviewer(), 'ar-1', input)).rejects.toThrow(/^ENVELOPE_NOT_IN_PACK: /);
        // A pack describing another rail only.
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValueOnce(
            subject({ agentPack: { id: 'pack-1', sectionsJson: { spendingAuthority: [envelope({ rail: 'AP4M' })] } } }),
        );
        await expect(confirmAgentHasNoPaymentAbility(reviewer(), 'ar-1', input)).rejects.toThrow(/^ENVELOPE_NOT_IN_PACK: /);
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValueOnce(
            subject({ agentPack: { id: 'pack-1', sectionsJson: { spendingAuthority: [envelope({ status: 'WITHDRAWN' })] } } }),
        );
        await expect(confirmAgentHasNoPaymentAbility(reviewer(), 'ar-1', input)).rejects.toThrow(/^ENVELOPE_ALREADY_WITHDRAWN: /);
    });

    it('opens one withdrawal per pack and rail: an existing one, or a racing one, is refused', async () => {
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValue(subject());
        mockDb.accessReviewAgentSpendingWithdrawal.findFirst.mockResolvedValueOnce({ id: 'wd-0' });
        await expect(confirmAgentHasNoPaymentAbility(reviewer(), 'ar-1', input)).rejects.toThrow(/^WITHDRAWAL_ALREADY_PROPOSED: /);
        expect(mockDb.accessReviewAgentSpendingWithdrawal.create).not.toHaveBeenCalled();

        mockDb.accessReviewAgentSpendingWithdrawal.findFirst.mockResolvedValue(null);
        mockDb.accessReviewAgentSpendingWithdrawal.create.mockRejectedValueOnce(Object.assign(new Error('unique'), { code: 'P2002' }));
        await expect(confirmAgentHasNoPaymentAbility(reviewer(), 'ar-1', input)).rejects.toThrow(/^WITHDRAWAL_ALREADY_PROPOSED: /);

        // Any other failure is not a refusal, and is not dressed as one.
        mockDb.accessReviewAgentSpendingWithdrawal.create.mockRejectedValueOnce(new Error('connection reset'));
        await expect(confirmAgentHasNoPaymentAbility(reviewer(), 'ar-1', input)).rejects.toThrow('connection reset');
        mockDb.accessReviewAgentSpendingWithdrawal.create.mockRejectedValueOnce(null);
        await expect(confirmAgentHasNoPaymentAbility(reviewer(), 'ar-1', input)).rejects.toBeNull();
        expect(mockLogEvent).not.toHaveBeenCalled();
    });

    it('opens a PENDING withdrawal on the person’s word, and confirms nothing by itself', async () => {
        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValue(subject());
        mockDb.accessReviewAgentSpendingWithdrawal.findFirst.mockResolvedValue(null);
        mockDb.accessReviewAgentSpendingWithdrawal.create.mockResolvedValue({ id: 'wd-new' });

        const out = await confirmAgentHasNoPaymentAbility(reviewer(), 'ar-1', input);

        expect(out).toEqual({ withdrawalId: 'wd-new', grounds: ['NO_PAYMENT_ABILITY_CONFIRMED'] });
        expect(mockDb.accessReviewAgentSpendingWithdrawal.create.mock.calls[0][0].data).toEqual({
            tenantId: 'tenant-1',
            accessReviewId: 'ar-1',
            decisionId: 'dec-1',
            packId: 'pack-1',
            agentId: 'agent-1',
            rail: 'AGENT_PAY_TOKEN',
            declaredAt: new Date('2026-10-01T00:00:00.000Z'),
            statusAtPack: 'REVIEWED',
            expiresAt: new Date('2027-01-01T00:00:00.000Z'),
            grounds: ['NO_PAYMENT_ABILITY_CONFIRMED'],
            proposedByUserId: 'reviewer-1',
            subjectOwnerUserId: 'owner-1',
        });
        expect(mockSetReviewStatus).toHaveBeenCalledWith(mockDb, expect.anything(), 'ar-1', 'IN_REVIEW');
        expect(mockWithdraw).not.toHaveBeenCalled();
        expect(mockLogEvent.mock.calls[0][2].action).toBe('ACCESS_REVIEW_AGENT_SPENDING_WITHDRAWAL_PROPOSED');

        mockDb.accessReviewConnectedDecision.findFirst.mockResolvedValue(subject({ accessReview: campaign({ status: 'IN_REVIEW' }) }));
        mockSetReviewStatus.mockClear();
        await confirmAgentHasNoPaymentAbility(reviewer(), 'ar-1', input);
        expect(mockSetReviewStatus).not.toHaveBeenCalled();
    });
});

// ── Close ───────────────────────────────────────────────────────────────

describe('closeAgentAccessReview refuses before it writes anything', () => {
    const decided = (id: string) => ({ id, subjectRef: `agent:${id}`, decision: 'CONFIRM', decidedAt: NOW, executedAt: null });

    it('takes the admin tier', async () => {
        await expect(closeAgentAccessReview(reviewer(), 'ar-1', NOW)).rejects.toThrow();
        expect(mockDb.accessReview.findFirst).not.toHaveBeenCalled();
    });

    it('refuses a missing, deleted, non-agent or closed campaign', async () => {
        mockDb.accessReview.findFirst.mockResolvedValueOnce(null);
        await expect(closeAgentAccessReview(admin(), 'ar-1', NOW)).rejects.toThrow('Access review not found');
        mockDb.accessReview.findFirst.mockResolvedValueOnce(campaign({ deletedAt: NOW }));
        await expect(closeAgentAccessReview(admin(), 'ar-1', NOW)).rejects.toThrow('Access review not found');
        mockDb.accessReview.findFirst.mockResolvedValueOnce(campaign({ scope: 'MEMBERS' }));
        await expect(closeAgentAccessReview(admin(), 'ar-1', NOW)).rejects.toThrow(/^NOT_AN_AGENT_CAMPAIGN: /);
        mockDb.accessReview.findFirst.mockResolvedValueOnce(campaign({ status: 'CLOSED' }));
        await expect(closeAgentAccessReview(admin(), 'ar-1', NOW)).rejects.toThrow(/^CAMPAIGN_CLOSED: /);
        expect(mockDb.accessReviewConnectedDecision.findMany).not.toHaveBeenCalled();
    });

    it('zero subjects is never complete, and an undecided subject holds the close', async () => {
        mockDb.accessReview.findFirst.mockResolvedValue(campaign({ status: 'IN_REVIEW' }));
        mockDb.accessReviewConnectedDecision.findMany.mockResolvedValueOnce([]);
        await expect(closeAgentAccessReview(admin(), 'ar-1', NOW)).rejects.toThrow(/^NO_SUBJECTS: /);
        mockDb.accessReviewConnectedDecision.findMany.mockResolvedValueOnce([
            decided('d1'), { ...decided('d2'), decision: null, decidedAt: null },
        ]);
        await expect(closeAgentAccessReview(admin(), 'ar-1', NOW))
            .rejects.toThrow('SUBJECTS_PENDING: 1 of 2 agent subject(s) are undecided');
    });

    it('needs a pack per subject, and no narrowing or withdrawal left undecided', async () => {
        mockDb.accessReview.findFirst.mockResolvedValue(campaign({ status: 'IN_REVIEW' }));
        mockDb.accessReviewConnectedDecision.findMany.mockResolvedValue([decided('d1'), decided('d2')]);

        mockDb.accessReviewAgentPack.count.mockResolvedValueOnce(1);
        await expect(closeAgentAccessReview(admin(), 'ar-1', NOW))
            .rejects.toThrow('PACKS_NOT_PREPARED: 1 of 2 subject(s) have a reviewer pack');

        mockDb.accessReviewAgentPack.count.mockResolvedValue(2);
        mockDb.accessReviewAgentNarrowing.count.mockResolvedValueOnce(3);
        await expect(closeAgentAccessReview(admin(), 'ar-1', NOW)).rejects.toThrow('NARROWINGS_PENDING: 3 narrowing(s) are undecided');

        mockDb.accessReviewAgentNarrowing.count.mockResolvedValue(0);
        mockDb.accessReviewAgentSpendingWithdrawal.count.mockResolvedValueOnce(1);
        await expect(closeAgentAccessReview(admin(), 'ar-1', NOW))
            .rejects.toThrow('WITHDRAWALS_PENDING: 1 spending withdrawal(s) are undecided');
        expect(mockDb.accessReview.updateMany).not.toHaveBeenCalled();
    });

    it('loses to a concurrent close at the claim, and writes nothing after it', async () => {
        mockDb.accessReview.findFirst.mockResolvedValue(campaign({ status: 'IN_REVIEW' }));
        mockDb.accessReviewConnectedDecision.findMany.mockResolvedValue([decided('d1')]);
        mockDb.accessReviewAgentPack.count.mockResolvedValue(1);
        mockDb.accessReviewAgentNarrowing.count.mockResolvedValue(0);
        mockDb.accessReviewAgentSpendingWithdrawal.count.mockResolvedValue(0);
        mockDb.accessReview.updateMany.mockResolvedValueOnce({ count: 0 });

        await expect(closeAgentAccessReview(admin(), 'ar-1', NOW)).rejects.toThrow('CAMPAIGN_CLOSED: another close won');
        expect(mockDb.accessReview.updateMany).toHaveBeenCalledWith({
            where: { id: 'ar-1', tenantId: 'tenant-1', deletedAt: null, status: { not: 'CLOSED' } },
            data: { status: 'CLOSED', closedAt: NOW, closedByUserId: 'admin-1' },
        });
        expect(mockLogEvent).not.toHaveBeenCalled();
    });
});

// ── The sampled second review ───────────────────────────────────────────

describe('recordAgentDecisionSampleOutcome', () => {
    function sample(overrides: Record<string, unknown> = {}) {
        return {
            id: 's-1', outcome: 'PENDING', accessReviewId: 'ar-1',
            accessReview: { scope: 'AGENT', reviewerUserId: 'reviewer-1' },
            decision: { id: 'dec-1', decidedByUserId: 'admin-1', subjectOwnerUserId: 'owner-1', subjectAgentId: 'agent-1' },
            ...overrides,
        };
    }

    it('refuses a missing sample, one in another kind of campaign, and a reader who may not read the pack', async () => {
        mockDb.accessReviewDecisionSampleAudit.findFirst.mockResolvedValueOnce(null);
        await expect(recordAgentDecisionSampleOutcome(reviewer(), 'ar-1', 's-1', { outcome: 'CONCURRED' }, NOW)).rejects.toThrow('Sample not found');
        mockDb.accessReviewDecisionSampleAudit.findFirst.mockResolvedValueOnce(sample({ accessReview: { scope: 'CONNECTED', reviewerUserId: 'reviewer-1' } }));
        await expect(recordAgentDecisionSampleOutcome(reviewer(), 'ar-1', 's-1', { outcome: 'CONCURRED' }, NOW)).rejects.toThrow(/^NOT_AN_AGENT_CAMPAIGN: /);
        mockDb.accessReviewDecisionSampleAudit.findFirst.mockResolvedValueOnce(sample());
        await expect(recordAgentDecisionSampleOutcome(bystander(), 'ar-1', 's-1', { outcome: 'CONCURRED' }, NOW))
            .rejects.toThrow('A sampled agent decision is answered by the campaign’s reviewer or a holder of admin.agent_registry');
    });

    it('the person who made the decision cannot review it, nor can the agent’s owner', async () => {
        mockDb.accessReviewDecisionSampleAudit.findFirst.mockResolvedValueOnce(
            sample({ decision: { id: 'dec-1', decidedByUserId: 'reviewer-1', subjectOwnerUserId: 'owner-1', subjectAgentId: 'agent-1' } }),
        );
        await expect(recordAgentDecisionSampleOutcome(reviewer(), 'ar-1', 's-1', { outcome: 'CONCURRED' }, NOW)).rejects.toThrow('sample_audit_self_review');
        expect(mockAppend).toHaveBeenLastCalledWith(expect.objectContaining({
            entity: 'AccessReviewDecisionSampleAudit', entityId: 's-1',
            detailsJson: expect.objectContaining({ reason: 'sample_audit_self_review' }),
        }));

        mockDb.registeredAgent.findFirst.mockResolvedValueOnce({ ownerUserId: 'reviewer-1' });
        mockDb.accessReviewDecisionSampleAudit.findFirst.mockResolvedValueOnce(sample());
        await expect(recordAgentDecisionSampleOutcome(reviewer(), 'ar-1', 's-1', { outcome: 'CONCURRED' }, NOW)).rejects.toThrow('agent_owner_cannot_review');
        expect(mockDb.accessReviewDecisionSampleAudit.updateMany).not.toHaveBeenCalled();
    });

    it('answers a sample once, with dissent codes exactly when it dissents', async () => {
        mockDb.accessReviewDecisionSampleAudit.findFirst.mockResolvedValueOnce(sample({ outcome: 'CONCURRED' }));
        await expect(recordAgentDecisionSampleOutcome(reviewer(), 'ar-1', 's-1', { outcome: 'CONCURRED' }, NOW)).rejects.toThrow('Sample is already CONCURRED');

        mockDb.accessReviewDecisionSampleAudit.findFirst.mockResolvedValue(sample());
        await expect(recordAgentDecisionSampleOutcome(reviewer(), 'ar-1', 's-1', { outcome: 'DISSENTED' }, NOW))
            .rejects.toThrow('A DISSENTED sample must name at least one dissent code');
        await expect(recordAgentDecisionSampleOutcome(reviewer(), 'ar-1', 's-1', {
            outcome: 'CONCURRED', dissentCodes: ['ACCESS_SHOULD_HAVE_BEEN_REVOKED'],
        }, NOW)).rejects.toThrow('Dissent codes belong only to a DISSENTED sample');

        mockDb.accessReviewDecisionSampleAudit.updateMany.mockResolvedValueOnce({ count: 0 });
        await expect(recordAgentDecisionSampleOutcome(reviewer(), 'ar-1', 's-1', { outcome: 'INDETERMINATE' }, NOW))
            .rejects.toThrow('Sample is no longer pending');
        expect(mockLogEvent).not.toHaveBeenCalled();
    });

    it('records a dissent with each code once, and audits it', async () => {
        mockDb.accessReviewDecisionSampleAudit.findFirst.mockResolvedValue(sample());
        mockDb.accessReviewDecisionSampleAudit.updateMany.mockResolvedValue({ count: 1 });

        const out = await recordAgentDecisionSampleOutcome(reviewer(), 'ar-1', 's-1', {
            outcome: 'DISSENTED',
            dissentCodes: ['ACCESS_SHOULD_HAVE_BEEN_REVOKED', 'ACCESS_SHOULD_HAVE_BEEN_REVOKED'],
        }, NOW);

        expect(out).toEqual({ sampleId: 's-1', outcome: 'DISSENTED' });
        expect(mockDb.accessReviewDecisionSampleAudit.updateMany).toHaveBeenCalledWith({
            where: { id: 's-1', tenantId: 'tenant-1', outcome: 'PENDING' },
            data: {
                outcome: 'DISSENTED',
                dissentCodes: ['ACCESS_SHOULD_HAVE_BEEN_REVOKED'],
                reviewedByUserId: 'reviewer-1',
                reviewedAt: NOW,
            },
        });
        expect(mockLogEvent.mock.calls[0][2]).toEqual(expect.objectContaining({
            action: 'ACCESS_REVIEW_DECISION_SAMPLE_RECORDED',
            entityId: 's-1',
        }));
    });
});

// ── Reading the packs, and asking for them ──────────────────────────────

describe('getAgentReviewPacks refuses before it reads a pack', () => {
    it('refuses a missing campaign, another kind of campaign, and a reader who is neither reviewer nor register holder', async () => {
        mockDb.accessReview.findFirst.mockResolvedValueOnce(null);
        await expect(getAgentReviewPacks(reviewer(), 'ar-1')).rejects.toThrow('Access review not found');
        mockDb.accessReview.findFirst.mockResolvedValueOnce({ ...campaign({ scope: 'MEMBERS' }), evidenceFileRecordId: null });
        await expect(getAgentReviewPacks(reviewer(), 'ar-1')).rejects.toThrow(/^NOT_AN_AGENT_CAMPAIGN: /);
        mockDb.accessReview.findFirst.mockResolvedValueOnce({ ...campaign(), evidenceFileRecordId: null });
        await expect(getAgentReviewPacks(bystander(), 'ar-1'))
            .rejects.toThrow('A reviewer pack is readable by the campaign’s reviewer and by holders of admin.agent_registry');
        expect(mockDb.accessReviewAgentPack.findMany).not.toHaveBeenCalled();
    });
});

describe('requestAgentReviewPacks asks every refusal of the preparation first', () => {
    const head = (overrides: Record<string, unknown> = {}) => ({
        id: 'ar-1', scope: 'AGENT', status: 'OPEN', createdAt: NOW, preparerAgentId: 'prep-1', crossPreparerAgentId: null, ...overrides,
    });

    it('is started by a person, never by a key or an agent', async () => {
        await expect(requestAgentReviewPacks(admin({ apiKeyId: 'key-1' }), 'ar-1')).rejects.toThrow(/^PREPARE_REQUIRES_PERSON: /);
        await expect(requestAgentReviewPacks(admin({ agentId: 'agent-7' }), 'ar-1')).rejects.toThrow(/^PREPARE_REQUIRES_PERSON: /);
        expect(mockRunInTenantContext).not.toHaveBeenCalled();
    });

    it('refuses a campaign that is missing, not an agent one, past OPEN, without a preparer, already prepared or empty', async () => {
        mockDb.accessReview.findFirst.mockResolvedValueOnce(null);
        await expect(requestAgentReviewPacks(admin(), 'ar-1')).rejects.toThrow('Access review not found');
        mockDb.accessReview.findFirst.mockResolvedValueOnce(head({ scope: 'CONNECTED' }));
        await expect(requestAgentReviewPacks(admin(), 'ar-1')).rejects.toThrow(/^NOT_AN_AGENT_CAMPAIGN: /);
        mockDb.accessReview.findFirst.mockResolvedValueOnce(head({ status: 'IN_REVIEW' }));
        await expect(requestAgentReviewPacks(admin(), 'ar-1'))
            .rejects.toThrow('CAMPAIGN_CLOSED: packs are prepared before any decision; this campaign is IN_REVIEW');
        mockDb.accessReview.findFirst.mockResolvedValueOnce(head({ preparerAgentId: null }));
        await expect(requestAgentReviewPacks(admin(), 'ar-1')).rejects.toThrow(/^PREPARER_REQUIRED: /);

        mockDb.accessReview.findFirst.mockResolvedValue(head());
        mockDb.accessReviewAgentPack.count.mockResolvedValueOnce(4);
        await expect(requestAgentReviewPacks(admin(), 'ar-1')).rejects.toThrow(/^PACKS_ALREADY_PREPARED: /);
        mockDb.accessReviewAgentPack.count.mockResolvedValueOnce(0);
        mockDb.accessReviewConnectedDecision.findMany.mockResolvedValueOnce([]);
        await expect(requestAgentReviewPacks(admin(), 'ar-1')).rejects.toThrow(/^NO_SUBJECTS: /);
        expect(mockFindTenantJob).not.toHaveBeenCalled();
    });
});

describe('readAgentPackPreparation: what the page is told about the background job', () => {
    function job(state: string, extra: Record<string, unknown> = {}) {
        return { getState: jest.fn(async () => state), ...extra };
    }

    it('looks the job up by the campaign’s id, in the caller’s workspace', async () => {
        mockFindTenantJob.mockResolvedValueOnce(null);
        await expect(readAgentPackPreparation(reviewer(), 'ar-1')).resolves.toBeNull();
        expect(mockFindTenantJob).toHaveBeenCalledWith('agent-recert-packs-ar-1', 'tenant-1', 'agent-recert-packs-prepare');
    });

    it('shows nothing once the job completed: the packs are there to read', async () => {
        mockFindTenantJob.mockResolvedValueOnce(job('completed'));
        await expect(readAgentPackPreparation(reviewer(), 'ar-1')).resolves.toBeNull();
    });

    it('shows a failure’s reason only when it is one of the module’s refusal sentences', async () => {
        mockFindTenantJob.mockResolvedValueOnce(job('failed', { failedReason: 'NO_SUBJECTS: this campaign has no subjects' }));
        await expect(readAgentPackPreparation(reviewer(), 'ar-1'))
            .resolves.toEqual({ state: 'FAILED', reason: 'NO_SUBJECTS: this campaign has no subjects' });
        mockFindTenantJob.mockResolvedValueOnce(job('failed', { failedReason: 'connect ECONNREFUSED 10.0.0.4:5432' }));
        await expect(readAgentPackPreparation(reviewer(), 'ar-1')).resolves.toEqual({ state: 'FAILED', reason: null });
        mockFindTenantJob.mockResolvedValueOnce(job('failed'));
        await expect(readAgentPackPreparation(reviewer(), 'ar-1')).resolves.toEqual({ state: 'FAILED', reason: null });
    });

    it('reports a running or waiting job with its progress, and only finite numbers as progress', async () => {
        mockFindTenantJob.mockResolvedValueOnce(job('active', { progress: { done: 12, total: 40 } }));
        await expect(readAgentPackPreparation(reviewer(), 'ar-1')).resolves.toEqual({ state: 'RUNNING', done: 12, total: 40 });
        mockFindTenantJob.mockResolvedValueOnce(job('waiting', { progress: { done: Number.NaN, total: 'forty' } }));
        await expect(readAgentPackPreparation(reviewer(), 'ar-1')).resolves.toEqual({ state: 'QUEUED', done: 0, total: null });
        mockFindTenantJob.mockResolvedValueOnce(job('delayed', { progress: null }));
        await expect(readAgentPackPreparation(reviewer(), 'ar-1')).resolves.toEqual({ state: 'QUEUED', done: 0, total: null });
        mockFindTenantJob.mockResolvedValueOnce(job('prioritized', { progress: { done: 3, total: Number.POSITIVE_INFINITY } }));
        await expect(readAgentPackPreparation(reviewer(), 'ar-1')).resolves.toEqual({ state: 'QUEUED', done: 3, total: null });
    });

    it('a state it does not know, or a queue it cannot read, is UNKNOWN, never nothing', async () => {
        mockFindTenantJob.mockResolvedValueOnce(job('unknown'));
        await expect(readAgentPackPreparation(reviewer(), 'ar-1')).resolves.toEqual({ state: 'UNKNOWN' });

        mockFindTenantJob.mockRejectedValueOnce(new Error('redis unreachable'));
        await expect(readAgentPackPreparation(reviewer(), 'ar-1')).resolves.toEqual({ state: 'UNKNOWN' });
        expect(mockWarn).toHaveBeenLastCalledWith('agent pack preparation: queue unreadable', expect.objectContaining({
            accessReviewId: 'ar-1', error: 'redis unreachable',
        }));

        mockFindTenantJob.mockRejectedValueOnce('socket closed');
        await expect(readAgentPackPreparation(reviewer(), 'ar-1')).resolves.toEqual({ state: 'UNKNOWN' });
        expect(mockWarn).toHaveBeenLastCalledWith('agent pack preparation: queue unreadable', expect.objectContaining({ error: 'socket closed' }));
    });
});

describe('prepareAgentReviewPacksForRequester: the job’s half, as the person who asked', () => {
    const base = { tenantId: 'tenant-1', accessReviewId: 'ar-1', requestedByUserId: 'admin-1', requestId: 'req-9' };
    const refusedRow = () => mockLogEvent.mock.calls.find((c) => c[2].action === 'ACCESS_REVIEW_AGENT_PACKS_REFUSED')?.[2];

    it('a requester who is no longer a member is refused, on the record of the tenant’s system job', async () => {
        const systemCtx = makeRequestContext('ADMIN', { userId: 'system:job' });
        mockBuildSystemCtx.mockResolvedValueOnce(systemCtx);

        await expect(prepareAgentReviewPacksForRequester({ ...base, ctx: null })).rejects.toThrow(/^REQUESTER_NOT_AUTHORISED: /);

        expect(mockBuildSystemCtx).toHaveBeenCalledWith({ tenantId: 'tenant-1', job: 'agent-recert-packs-prepare', requestId: 'req-9' });
        expect(mockLogEvent).toHaveBeenCalledWith(mockDb, systemCtx, expect.anything());
        expect(refusedRow()?.detailsJson).toEqual(expect.objectContaining({
            reason: 'REQUESTER_NOT_AUTHORISED', requestedByUserId: 'admin-1', attributedTo: 'TENANT_SYSTEM_JOB',
        }));
        expect(mockRecordMetric).toHaveBeenCalledWith({ outcome: 'refused', path: 'job' });
    });

    it('a requester who lost access_reviews.create is refused on their own record', async () => {
        const perms = getPermissionsForRole('ADMIN');
        const ctx = admin({ appPermissions: { ...perms, access_reviews: { ...perms.access_reviews, create: false } } });

        await expect(prepareAgentReviewPacksForRequester({ ...base, ctx })).rejects.toThrow(/^REQUESTER_NOT_AUTHORISED: /);

        expect(mockBuildSystemCtx).not.toHaveBeenCalled();
        expect(refusedRow()?.detailsJson).toEqual(expect.objectContaining({ attributedTo: 'REQUESTER' }));
    });

    it('names the two refusals the shared helpers make without a code of their own', async () => {
        mockDb.accessReview.findFirst.mockResolvedValueOnce(null);
        await expect(prepareAgentReviewPacksForRequester({ ...base, ctx: admin() })).rejects.toThrow('Access review not found');
        expect(refusedRow()?.detailsJson.reason).toBe('CAMPAIGN_NOT_FOUND');

        mockLogEvent.mockClear();
        // Holding the key but not the admin tier: the head's own policy refuses.
        const editorPerms = getPermissionsForRole('EDITOR');
        const editor = makeRequestContext('EDITOR', {
            appPermissions: { ...editorPerms, access_reviews: { ...editorPerms.access_reviews, create: true } },
        });
        await expect(prepareAgentReviewPacksForRequester({ ...base, ctx: editor })).rejects.toThrow();
        expect(refusedRow()?.detailsJson.reason).toBe('REQUESTER_NOT_ADMIN');
    });

    it('a fault that is not a refusal writes no row, and counts as an error', async () => {
        mockRunInTenantContext.mockImplementationOnce(async () => { throw new Error('connection terminated'); });
        await expect(prepareAgentReviewPacksForRequester({ ...base, ctx: admin() })).rejects.toThrow('connection terminated');
        expect(mockLogEvent).not.toHaveBeenCalled();
        expect(mockRecordMetric).toHaveBeenCalledWith({ outcome: 'error', path: 'job' });

        mockRunInTenantContext.mockImplementationOnce(async () => { throw 'not an error'; });
        await expect(prepareAgentReviewPacksForRequester({ ...base, ctx: admin() })).rejects.toBe('not an error');
        expect(mockLogEvent).not.toHaveBeenCalled();
    });

    it('a refusal whose row cannot be written is still the refusal', async () => {
        mockLogEvent.mockRejectedValueOnce(new Error('audit chain locked'));
        mockBuildSystemCtx.mockResolvedValueOnce(makeRequestContext('ADMIN'));

        await expect(prepareAgentReviewPacksForRequester({ ...base, ctx: null })).rejects.toThrow(/^REQUESTER_NOT_AUTHORISED: /);
        expect(mockWarn).toHaveBeenCalledWith('agent pack preparation: refusal not audited', expect.objectContaining({
            accessReviewId: 'ar-1', reason: 'REQUESTER_NOT_AUTHORISED', error: 'audit chain locked',
        }));

        mockBuildSystemCtx.mockRejectedValueOnce('no system user');
        await expect(prepareAgentReviewPacksForRequester({ ...base, ctx: null })).rejects.toThrow(/^REQUESTER_NOT_AUTHORISED: /);
        expect(mockWarn).toHaveBeenLastCalledWith('agent pack preparation: refusal not audited', expect.objectContaining({ error: 'no system user' }));
    });
});
