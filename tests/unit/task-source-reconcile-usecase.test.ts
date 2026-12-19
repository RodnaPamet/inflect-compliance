/**
 * `reconcileTaskSource` — every reconciler's write and every early exit,
 * driven through the dispatcher on a fake tenant transaction.
 *
 * The integration suites prove the happy paths against a real database.
 * This file pins the decisions in between: which pointer wins, which
 * source state is left alone, which exits are MISSING_TARGET (a WARN an
 * operator can alert on) and which are NOT_APPLICABLE (a DEBUG on every
 * ordinary close), and when a control-gap close queues an automated
 * re-check rather than recording an attestation.
 */
import type { PrismaTx } from '@/lib/db-context';
import { makeRequestContext } from '../helpers/make-context';

const mockLogEvent = jest.fn();
const mockWarn = jest.fn();
const mockDebug = jest.fn();
const mockApplyPolicyReviewed = jest.fn();

jest.mock('@/app-layer/events/audit', () => ({ logEvent: (...a: unknown[]) => mockLogEvent(...a) }));
jest.mock('@/lib/observability/logger', () => ({
    logger: {
        info: jest.fn(),
        warn: (...a: unknown[]) => mockWarn(...a),
        debug: (...a: unknown[]) => mockDebug(...a),
        error: jest.fn(),
    },
}));
jest.mock('@/app-layer/usecases/policy', () => ({
    applyPolicyReviewed: (...a: unknown[]) => mockApplyPolicyReviewed(...a),
}));

import {
    reconcileTaskSource,
    readReconcileTally,
    resetReconcileTally,
    SKIP_SEVERITY,
} from '@/app-layer/usecases/task-source-reconcile';

const ctx = makeRequestContext('EDITOR', { userId: 'user-1', tenantId: 'tenant-1' });

function fakeDb() {
    return {
        task: { findFirst: jest.fn() },
        assetVulnerability: { findFirst: jest.fn().mockResolvedValue(null), update: jest.fn() },
        riskAppetiteBreach: { findFirst: jest.fn().mockResolvedValue(null), update: jest.fn() },
        kriReading: { findFirst: jest.fn().mockResolvedValue(null), update: jest.fn() },
        finding: { findFirst: jest.fn(), update: jest.fn() },
        control: { findFirst: jest.fn(), update: jest.fn() },
        controlTestPlan: { findFirst: jest.fn() },
        controlTestRun: { create: jest.fn() },
        taskLink: { findFirst: jest.fn() },
        policy: { findFirst: jest.fn() },
        evidence: { findFirst: jest.fn(), update: jest.fn() },
    };
}

type Db = ReturnType<typeof fakeDb>;
let db: Db;

function task(over: Record<string, unknown> = {}) {
    return {
        id: 'task-1',
        type: 'TASK',
        source: 'MANUAL',
        controlId: null,
        findingId: null,
        metadataJson: null,
        ...over,
    };
}

function run(status = 'RESOLVED', fromStatus?: string) {
    return reconcileTaskSource(db as unknown as PrismaTx, ctx, 'task-1', status, fromStatus);
}

/** The three back-pointer probes every terminal close makes and, on an
 *  ordinary task, finds nothing. */
const ORDINARY_SKIPS = [
    { reconciler: 'vulnerability', reason: 'vulnerability_pointer_absent', severity: 'NOT_APPLICABLE' },
    { reconciler: 'risk_appetite_breach', reason: 'appetite_breach_pointer_absent', severity: 'NOT_APPLICABLE' },
    { reconciler: 'kri_breach', reason: 'kri_reading_pointer_absent', severity: 'NOT_APPLICABLE' },
];

beforeEach(() => {
    jest.clearAllMocks();
    resetReconcileTally();
    db = fakeDb();
});

describe('dispatch exits', () => {
    it.each(['OPEN', 'IN_PROGRESS', 'CANCELED'])('does nothing for a %s status', async (status) => {
        const out = await run(status);

        expect(out).toEqual({
            taskId: 'task-1',
            applied: [],
            skipped: [{ reconciler: 'dispatch', reason: 'status_not_terminal', severity: 'NOT_APPLICABLE' }],
        });
        expect(db.task.findFirst).not.toHaveBeenCalled();
        expect(readReconcileTally()).toEqual({ 'skip:dispatch:status_not_terminal': 1 });
        expect(mockDebug).toHaveBeenCalledWith(
            'task-source-reconcile: dispatch skipped (status_not_terminal)',
            expect.objectContaining({ taskId: 'task-1', status }),
        );
        expect(mockWarn).not.toHaveBeenCalled();
    });

    it('does not reconcile twice when a RESOLVED task is CLOSED', async () => {
        const out = await run('CLOSED', 'RESOLVED');

        expect(out.skipped).toEqual([
            { reconciler: 'dispatch', reason: 'already_reconciled_on_resolve', severity: 'NOT_APPLICABLE' },
        ]);
        expect(db.task.findFirst).not.toHaveBeenCalled();
    });

    it('reconciles a close whose previous status was not terminal', async () => {
        db.task.findFirst.mockResolvedValue(task());

        const out = await run('CLOSED', 'IN_PROGRESS');

        expect(out.skipped).toEqual(ORDINARY_SKIPS);
        expect(db.task.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'task-1', tenantId: 'tenant-1' },
        }));
    });

    it('warns, as a missing target, when the task cannot be read', async () => {
        db.task.findFirst.mockResolvedValue(null);

        const out = await run();

        expect(out.skipped).toEqual([
            { reconciler: 'dispatch', reason: 'task_not_found', severity: 'MISSING_TARGET' },
        ]);
        expect(db.assetVulnerability.findFirst).not.toHaveBeenCalled();
        expect(mockWarn).toHaveBeenCalledWith(
            'task-source-reconcile: dispatch skipped (task_not_found)',
            expect.objectContaining({ severity: 'MISSING_TARGET' }),
        );
    });

    it('records the three back-pointer probes as not applicable on an ordinary task', async () => {
        db.task.findFirst.mockResolvedValue(task());

        const out = await run();

        expect(out).toEqual({ taskId: 'task-1', applied: [], skipped: ORDINARY_SKIPS });
        expect(db.finding.findFirst).not.toHaveBeenCalled();
        expect(db.control.findFirst).not.toHaveBeenCalled();
        expect(db.taskLink.findFirst).not.toHaveBeenCalled();
        expect(mockLogEvent).not.toHaveBeenCalled();
        expect(readReconcileTally()).toEqual({
            'skip:vulnerability:vulnerability_pointer_absent': 1,
            'skip:risk_appetite_breach:appetite_breach_pointer_absent': 1,
            'skip:kri_breach:kri_reading_pointer_absent': 1,
        });
    });

    it('classifies every skip reason', () => {
        for (const severity of Object.values(SKIP_SEVERITY)) {
            expect(['MISSING_TARGET', 'NOT_APPLICABLE']).toContain(severity);
        }
    });
});

describe('vulnerability', () => {
    it.each(['OPEN', 'MITIGATING'])('mitigates a %s vulnerability the task was raised for', async (status) => {
        db.task.findFirst.mockResolvedValue(task());
        db.assetVulnerability.findFirst.mockResolvedValue({ id: 'vuln-1', status });
        db.assetVulnerability.update.mockResolvedValue({ id: 'vuln-1', status: 'MITIGATED' });

        const out = await run();

        expect(db.assetVulnerability.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { remediationTaskId: 'task-1', tenantId: 'tenant-1' },
        }));
        expect(db.assetVulnerability.update).toHaveBeenCalledWith({
            where: { id: 'vuln-1' },
            data: { status: 'MITIGATED' },
        });
        expect(mockLogEvent).toHaveBeenCalledWith(db, ctx, expect.objectContaining({
            action: 'ASSET_VULNERABILITY_UPDATED',
            entityId: 'vuln-1',
            detailsJson: expect.objectContaining({ fromStatus: status, toStatus: 'MITIGATED' }),
            metadata: { taskId: 'task-1', from: status, to: 'MITIGATED' },
        }));
        expect(out.applied).toEqual(['vulnerability']);
        expect(readReconcileTally()['applied:vulnerability']).toBe(1);
    });

    it.each(['MITIGATED', 'ACCEPTED', 'RESOLVED'])('leaves a %s vulnerability alone', async (status) => {
        db.task.findFirst.mockResolvedValue(task());
        db.assetVulnerability.findFirst.mockResolvedValue({ id: 'vuln-1', status });

        const out = await run();

        expect(db.assetVulnerability.update).not.toHaveBeenCalled();
        expect(out.applied).toEqual([]);
        expect(out.skipped[0]).toEqual({
            reconciler: 'vulnerability', reason: 'vulnerability_not_active', severity: 'NOT_APPLICABLE',
        });
        expect(mockDebug).toHaveBeenCalledWith(
            'task-source-reconcile: vulnerability skipped (vulnerability_not_active)',
            expect.objectContaining({ vulnerabilityId: 'vuln-1', status }),
        );
    });
});

describe('risk-appetite and KRI breaches', () => {
    it('resolves an open appetite breach the task was raised for', async () => {
        db.task.findFirst.mockResolvedValue(task());
        db.riskAppetiteBreach.findFirst.mockResolvedValue({ id: 'br-1', breachType: 'RISK_SCORE' });

        const out = await run();

        expect(db.riskAppetiteBreach.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { remediationTaskId: 'task-1', tenantId: 'tenant-1', resolvedAt: null },
        }));
        expect(db.riskAppetiteBreach.update).toHaveBeenCalledWith({
            where: { id: 'br-1' },
            data: { resolvedAt: expect.any(Date) },
        });
        expect(mockLogEvent).toHaveBeenCalledWith(db, ctx, expect.objectContaining({
            action: 'RISK_APPETITE_BREACH_RECONCILED',
            entityId: 'br-1',
            details: 'Appetite breach (RISK_SCORE) resolved on remediation-task close',
        }));
        expect(out.applied).toEqual(['risk_appetite_breach']);
    });

    it('marks an unaddressed KRI reading addressed, audited against its indicator', async () => {
        db.task.findFirst.mockResolvedValue(task());
        db.kriReading.findFirst.mockResolvedValue({ id: 'rd-1', kriId: 'kri-9' });

        const out = await run();

        expect(db.kriReading.update).toHaveBeenCalledWith({
            where: { id: 'rd-1' },
            data: { addressedAt: expect.any(Date) },
        });
        expect(mockLogEvent).toHaveBeenCalledWith(db, ctx, expect.objectContaining({
            action: 'KRI_BREACH_RECONCILED',
            entityType: 'KeyRiskIndicator',
            entityId: 'kri-9',
            metadata: { taskId: 'task-1', kriId: 'kri-9', readingId: 'rd-1' },
        }));
        expect(out.applied).toEqual(['kri_breach']);
    });

    it('runs every exclusive reconciler a task points at, in order', async () => {
        db.task.findFirst.mockResolvedValue(task({ findingId: 'f-1' }));
        db.assetVulnerability.findFirst.mockResolvedValue({ id: 'vuln-1', status: 'OPEN' });
        db.assetVulnerability.update.mockResolvedValue({ id: 'vuln-1', status: 'MITIGATED' });
        db.riskAppetiteBreach.findFirst.mockResolvedValue({ id: 'br-1', breachType: 'X' });
        db.kriReading.findFirst.mockResolvedValue({ id: 'rd-1', kriId: 'kri-1' });
        db.finding.findFirst.mockResolvedValue({ id: 'f-1', status: 'OPEN' });

        const out = await run();

        expect(out.applied).toEqual(['vulnerability', 'risk_appetite_breach', 'kri_breach', 'finding']);
        expect(out.skipped).toEqual([]);
    });
});

describe('finding', () => {
    it('closes the finding the task names, verified by the closer', async () => {
        db.task.findFirst.mockResolvedValue(task({ findingId: 'f-1', metadataJson: { findingId: 'f-meta' } }));
        db.finding.findFirst.mockResolvedValue({ id: 'f-1', status: 'IN_PROGRESS' });

        const out = await run();

        // The task's own column wins over the metadata copy.
        expect(db.finding.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'f-1', tenantId: 'tenant-1' },
        }));
        expect(db.finding.update).toHaveBeenCalledWith({
            where: { id: 'f-1' },
            data: { status: 'CLOSED', verifiedBy: 'user-1', verifiedAt: expect.any(Date) },
        });
        expect(mockLogEvent).toHaveBeenCalledWith(db, ctx, expect.objectContaining({
            action: 'STATUS_CHANGE',
            entityType: 'Finding',
            details: 'IN_PROGRESS → CLOSED on remediation-task close',
        }));
        expect(out.applied).toEqual(['finding']);
    });

    it('falls back to the finding named in the task metadata', async () => {
        db.task.findFirst.mockResolvedValue(task({ metadataJson: { findingId: 'f-meta' } }));
        db.finding.findFirst.mockResolvedValue({ id: 'f-meta', status: 'OPEN' });

        const out = await run();

        expect(db.finding.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'f-meta' } }));
        expect(out.applied).toEqual(['finding']);
    });

    it('warns when the finding is already closed, and writes nothing', async () => {
        db.task.findFirst.mockResolvedValue(task({ findingId: 'f-1' }));
        db.finding.findFirst.mockResolvedValue({ id: 'f-1', status: 'CLOSED' });

        const out = await run();

        expect(db.finding.update).not.toHaveBeenCalled();
        expect(out.skipped).toContainEqual({
            reconciler: 'finding', reason: 'finding_missing_or_already_closed', severity: 'MISSING_TARGET',
        });
        expect(mockWarn).toHaveBeenCalledWith(
            'task-source-reconcile: finding skipped (finding_missing_or_already_closed)',
            expect.objectContaining({ findingId: 'f-1', found: true, status: 'CLOSED' }),
        );
    });

    it('warns when the finding is gone', async () => {
        db.task.findFirst.mockResolvedValue(task({ findingId: 'f-gone' }));
        db.finding.findFirst.mockResolvedValue(null);

        await run();

        expect(mockWarn).toHaveBeenCalledWith(
            'task-source-reconcile: finding skipped (finding_missing_or_already_closed)',
            expect.objectContaining({ findingId: 'f-gone', found: false, status: null }),
        );
    });
});

describe('control gap', () => {
    it('ignores a control a task is merely linked to', async () => {
        db.task.findFirst.mockResolvedValue(task({ type: 'TASK', controlId: 'c-1' }));

        const out = await run();

        expect(db.control.findFirst).not.toHaveBeenCalled();
        expect(out.skipped).toEqual(ORDINARY_SKIPS);
    });

    it('ignores a control-gap task with no control', async () => {
        db.task.findFirst.mockResolvedValue(task({ type: 'CONTROL_GAP', controlId: null }));

        await run();

        expect(db.control.findFirst).not.toHaveBeenCalled();
    });

    it.each([
        ['missing', null, false, null],
        ['not applicable', { id: 'c-1', frequency: 'MONTHLY', applicability: 'NOT_APPLICABLE' }, true, 'NOT_APPLICABLE'],
    ])('warns when the control is %s', async (_label, control, found, applicability) => {
        db.task.findFirst.mockResolvedValue(task({ type: 'CONTROL_GAP', controlId: 'c-1' }));
        db.control.findFirst.mockResolvedValue(control);

        const out = await run();

        expect(db.control.update).not.toHaveBeenCalled();
        expect(out.skipped).toContainEqual({
            reconciler: 'control_gap', reason: 'control_missing_or_not_applicable', severity: 'MISSING_TARGET',
        });
        expect(mockWarn).toHaveBeenCalledWith(
            'task-source-reconcile: control_gap skipped (control_missing_or_not_applicable)',
            expect.objectContaining({ controlId: 'c-1', found, applicability }),
        );
    });

    it('records a re-test attestation when the task names no test plan', async () => {
        jest.useFakeTimers({ now: new Date('2026-01-31T10:00:00Z'), doNotFake: ['nextTick', 'setImmediate'] });
        try {
            db.task.findFirst.mockResolvedValue(task({ type: 'CONTROL_GAP', controlId: 'c-1' }));
            db.control.findFirst.mockResolvedValue({ id: 'c-1', frequency: 'QUARTERLY', applicability: 'APPLICABLE' });

            const out = await run();

            expect(db.controlTestPlan.findFirst).not.toHaveBeenCalled();
            const { data } = db.control.update.mock.calls[0][0];
            expect(data.lastTested).toEqual(new Date('2026-01-31T10:00:00Z'));
            // Calendar months, clamped: 31 January + a quarter is 30 April.
            expect((data.nextDueAt as Date).getUTCMonth()).toBe(3);
            expect(db.controlTestRun.create).not.toHaveBeenCalled();
            expect(mockLogEvent).toHaveBeenCalledWith(db, ctx, expect.objectContaining({
                action: 'CONTROL_GAP_TASK_RECONCILED',
                details: 'Control re-test attestation recorded on gap-task close',
                detailsJson: expect.objectContaining({ automated: false }),
                metadata: { taskId: 'task-1', controlId: 'c-1', requeuedRunId: null, testPlanId: null },
            }));
            expect(out.applied).toEqual(['control_gap']);
        } finally {
            jest.useRealTimers();
        }
    });

    it('leaves the next due date empty for an ad-hoc control', async () => {
        db.task.findFirst.mockResolvedValue(task({ type: 'CONTROL_GAP', controlId: 'c-1' }));
        db.control.findFirst.mockResolvedValue({ id: 'c-1', frequency: 'AD_HOC', applicability: 'APPLICABLE' });

        await run();

        expect(db.control.update.mock.calls[0][0].data.nextDueAt).toBeNull();
    });

    it.each([
        ['an automation type', { automationType: 'SCRIPT', method: 'MANUAL' }],
        ['the automated method', { automationType: 'MANUAL', method: 'AUTOMATED' }],
    ])('queues a re-check when the plan is automated by %s', async (_label, plan) => {
        db.task.findFirst.mockResolvedValue(task({
            type: 'CONTROL_GAP', controlId: 'c-1', metadataJson: { testPlanId: 'plan-1' },
        }));
        db.control.findFirst.mockResolvedValue({ id: 'c-1', frequency: 'MONTHLY', applicability: 'APPLICABLE' });
        db.controlTestPlan.findFirst.mockResolvedValue({ id: 'plan-1', ...plan });
        db.controlTestRun.create.mockResolvedValue({ id: 'run-7' });

        const out = await run();

        expect(db.controlTestPlan.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'plan-1', tenantId: 'tenant-1' },
        }));
        expect(db.controlTestRun.create).toHaveBeenCalledWith({
            data: {
                tenantId: 'tenant-1',
                controlId: 'c-1',
                testPlanId: 'plan-1',
                status: 'PLANNED',
                createdByUserId: 'user-1',
                requestId: ctx.requestId,
            },
            select: { id: true },
        });
        expect(mockLogEvent).toHaveBeenCalledWith(db, ctx, expect.objectContaining({
            details: 'Control re-check queued (automated) on gap-task close',
            detailsJson: expect.objectContaining({ automated: true }),
            metadata: { taskId: 'task-1', controlId: 'c-1', requeuedRunId: 'run-7', testPlanId: 'plan-1' },
        }));
        expect(out.applied).toEqual(['control_gap']);
    });

    it('records an attestation for a manual plan, naming the plan', async () => {
        db.task.findFirst.mockResolvedValue(task({
            type: 'CONTROL_GAP', controlId: 'c-1', metadataJson: { testPlanId: 'plan-1' },
        }));
        db.control.findFirst.mockResolvedValue({ id: 'c-1', frequency: 'MONTHLY', applicability: 'APPLICABLE' });
        db.controlTestPlan.findFirst.mockResolvedValue({ id: 'plan-1', automationType: 'MANUAL', method: 'MANUAL' });

        await run();

        expect(db.controlTestRun.create).not.toHaveBeenCalled();
        expect(mockLogEvent).toHaveBeenCalledWith(db, ctx, expect.objectContaining({
            metadata: { taskId: 'task-1', controlId: 'c-1', requeuedRunId: null, testPlanId: 'plan-1' },
        }));
    });

    it('records an attestation when the named plan no longer exists', async () => {
        db.task.findFirst.mockResolvedValue(task({
            type: 'CONTROL_GAP', controlId: 'c-1', metadataJson: { testPlanId: 'plan-gone' },
        }));
        db.control.findFirst.mockResolvedValue({ id: 'c-1', frequency: 'MONTHLY', applicability: 'APPLICABLE' });
        db.controlTestPlan.findFirst.mockResolvedValue(null);

        await run();

        expect(db.controlTestRun.create).not.toHaveBeenCalled();
        expect(mockLogEvent).toHaveBeenCalledWith(db, ctx, expect.objectContaining({
            metadata: expect.objectContaining({ testPlanId: null, requeuedRunId: null }),
        }));
    });
});

describe('policy review', () => {
    const reviewTask = () => task({ source: 'POLICY_REVIEW' });

    it('warns when the reminder has no policy link', async () => {
        db.task.findFirst.mockResolvedValue(reviewTask());
        db.taskLink.findFirst.mockResolvedValue(null);

        const out = await run();

        expect(db.taskLink.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { taskId: 'task-1', tenantId: 'tenant-1', entityType: 'POLICY' },
        }));
        expect(db.policy.findFirst).not.toHaveBeenCalled();
        expect(out.skipped).toContainEqual({
            reconciler: 'policy_review', reason: 'policy_link_absent', severity: 'MISSING_TARGET',
        });
    });

    it('warns when the linked policy is gone', async () => {
        db.task.findFirst.mockResolvedValue(reviewTask());
        db.taskLink.findFirst.mockResolvedValue({ entityId: 'pol-1' });
        db.policy.findFirst.mockResolvedValue(null);

        const out = await run();

        expect(mockApplyPolicyReviewed).not.toHaveBeenCalled();
        expect(out.skipped).toContainEqual({
            reconciler: 'policy_review', reason: 'policy_missing', severity: 'MISSING_TARGET',
        });
        expect(mockWarn).toHaveBeenCalledWith(
            'task-source-reconcile: policy_review skipped (policy_missing)',
            expect.objectContaining({ policyId: 'pol-1' }),
        );
    });

    it('does not stamp an archived policy reviewed', async () => {
        db.task.findFirst.mockResolvedValue(reviewTask());
        db.taskLink.findFirst.mockResolvedValue({ entityId: 'pol-1' });
        db.policy.findFirst.mockResolvedValue({ id: 'pol-1', status: 'ARCHIVED' });

        const out = await run();

        expect(mockApplyPolicyReviewed).not.toHaveBeenCalled();
        expect(out.applied).toEqual([]);
        expect(out.skipped).toContainEqual({
            reconciler: 'policy_review', reason: 'policy_archived', severity: 'NOT_APPLICABLE',
        });
    });

    it.each([
        ['a next review date', new Date('2027-01-01T00:00:00Z')],
        ['no next review date', null],
    ])('advances the review through the policy usecase, returning %s', async (_label, nextReviewAt) => {
        const policy = { id: 'pol-1', status: 'PUBLISHED', reviewFrequencyDays: 365, nextReviewAt: null };
        db.task.findFirst.mockResolvedValue(reviewTask());
        db.taskLink.findFirst.mockResolvedValue({ entityId: 'pol-1' });
        db.policy.findFirst.mockResolvedValue(policy);
        mockApplyPolicyReviewed.mockResolvedValue({ nextReviewAt });

        const out = await run();

        expect(mockApplyPolicyReviewed).toHaveBeenCalledWith(db, ctx, policy, {
            trigger: 'reminder_task_close',
            taskId: 'task-1',
        });
        expect(out.applied).toEqual(['policy_review']);
    });

    it('is not reached for a policy link on a task of another source', async () => {
        db.task.findFirst.mockResolvedValue(task({ source: 'MANUAL' }));

        await run();

        expect(db.taskLink.findFirst).not.toHaveBeenCalled();
        expect(mockApplyPolicyReviewed).not.toHaveBeenCalled();
    });
});

describe('evidence expiry', () => {
    const expiryTask = () => task({ source: 'EVIDENCE_EXPIRY' });

    it('warns when the reminder has no evidence link', async () => {
        db.task.findFirst.mockResolvedValue(expiryTask());
        db.taskLink.findFirst.mockResolvedValue(null);

        const out = await run();

        expect(db.taskLink.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { taskId: 'task-1', tenantId: 'tenant-1', entityType: 'EVIDENCE' },
        }));
        expect(out.skipped).toContainEqual({
            reconciler: 'evidence_expiry', reason: 'evidence_link_absent', severity: 'MISSING_TARGET',
        });
    });

    it('warns when the linked evidence is gone', async () => {
        db.task.findFirst.mockResolvedValue(expiryTask());
        db.taskLink.findFirst.mockResolvedValue({ entityId: 'ev-1' });
        db.evidence.findFirst.mockResolvedValue(null);

        const out = await run();

        expect(db.evidence.update).not.toHaveBeenCalled();
        expect(out.skipped).toContainEqual({
            reconciler: 'evidence_expiry', reason: 'evidence_missing', severity: 'MISSING_TARGET',
        });
    });

    it('rolls the review date forward by the evidence cadence', async () => {
        jest.useFakeTimers({ now: new Date('2026-01-31T10:00:00Z'), doNotFake: ['nextTick', 'setImmediate'] });
        try {
            db.task.findFirst.mockResolvedValue(expiryTask());
            db.taskLink.findFirst.mockResolvedValue({ entityId: 'ev-1' });
            db.evidence.findFirst.mockResolvedValue({ id: 'ev-1', reviewCycle: 'MONTHLY' });

            const out = await run();

            const { where, data } = db.evidence.update.mock.calls[0][0];
            expect(where).toEqual({ id: 'ev-1' });
            // 31 January + a month clamps to the end of February.
            const next = (data.nextReviewDate as Date).toISOString().slice(0, 10);
            expect(next).toBe('2026-02-28');
            expect(mockLogEvent).toHaveBeenCalledWith(db, ctx, expect.objectContaining({
                action: 'EVIDENCE_EXPIRY_RECONCILED',
                details: `Evidence refresh acknowledged on reminder-task close; next review ${next}`,
                metadata: expect.objectContaining({ taskId: 'task-1', evidenceId: 'ev-1' }),
            }));
            expect(out.applied).toEqual(['evidence_expiry']);
        } finally {
            jest.useRealTimers();
        }
    });

    it('acknowledges evidence with no review cadence without moving any date', async () => {
        db.task.findFirst.mockResolvedValue(expiryTask());
        db.taskLink.findFirst.mockResolvedValue({ entityId: 'ev-1' });
        db.evidence.findFirst.mockResolvedValue({ id: 'ev-1', reviewCycle: null });

        const out = await run();

        expect(db.evidence.update).not.toHaveBeenCalled();
        expect(mockLogEvent).toHaveBeenCalledWith(db, ctx, expect.objectContaining({
            details: 'Evidence refresh acknowledged on reminder-task close',
            metadata: { taskId: 'task-1', evidenceId: 'ev-1', nextReviewDate: null },
        }));
        expect(out.applied).toEqual(['evidence_expiry']);
    });
});
