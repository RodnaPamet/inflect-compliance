/**
 * The risk and control-test emitters each write ONE audit row and publish
 * ONE automation event. What they put in each is what an auditor and an
 * automation rule read later, so the wording and the data are asserted
 * here, branch by branch:
 *
 *   - `logEvent` folds `details` and the request id into one string, and
 *     copies `metadata` (by value) into `metadataJson`;
 *   - the risk emitters default a missing category to null and a missing
 *     status to OPEN, and word a link and an unlink differently;
 *   - the test-plan status event is PAUSED only for a move INTO PAUSED;
 *   - a failed run names its finding only when there is one;
 *   - an evidence unlink records what it destroyed only when told.
 */
import { strictMock } from '../../helpers/strict-mock';
import { makeRequestContext } from '../../helpers/make-context';

const mockAppendAuditEntry = jest.fn();
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntry: (...args: unknown[]) => mockAppendAuditEntry(...args),
    }),
);

const mockEmitAutomationEvent = jest.fn();
jest.mock('@/app-layer/automation', () =>
    strictMock('@/app-layer/automation', jest.requireActual('@/app-layer/automation'), {
        emitAutomationEvent: (...args: unknown[]) => mockEmitAutomationEvent(...args),
    }),
);

import type { PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import {
    emitRiskControlsMapped,
    emitRiskCreated,
    emitRiskStatusChanged,
    emitRiskUpdated,
} from '@/app-layer/events/risk.events';
import {
    emitTestEvidenceLinked,
    emitTestEvidenceUnlinked,
    emitTestPlanCreated,
    emitTestPlanStatusAutomationEvent,
    emitTestPlanStatusChanged,
    emitTestPlanUpdated,
    emitTestRunCompleted,
    emitTestRunCreated,
    emitTestRunFailed,
} from '@/app-layer/events/test.events';

const db = {} as PrismaTx;
const ctx = makeRequestContext('EDITOR', {
    tenantId: 'tenant-1',
    userId: 'user-1',
    requestId: 'req-1',
});

type AuditArg = {
    tenantId: string;
    userId: string;
    entity: string;
    entityId: string;
    action: string;
    details: string;
    detailsJson?: Record<string, unknown>;
    requestId: string;
    metadataJson?: Record<string, unknown>;
};

function onlyAuditRow(): AuditArg {
    expect(mockAppendAuditEntry).toHaveBeenCalledTimes(1);
    return mockAppendAuditEntry.mock.calls[0][0] as AuditArg;
}

type AutomationArg = {
    event: string;
    entityType: string;
    entityId: string;
    actorUserId: string;
    data: Record<string, unknown>;
};

function onlyAutomationEvent(): AutomationArg {
    expect(mockEmitAutomationEvent).toHaveBeenCalledTimes(1);
    return mockEmitAutomationEvent.mock.calls[0][1] as AutomationArg;
}

beforeEach(() => {
    mockAppendAuditEntry.mockReset().mockResolvedValue(undefined);
    mockEmitAutomationEvent.mockReset().mockResolvedValue(undefined);
});

describe('logEvent', () => {
    it('writes the request context alone when there are no details and no metadata', async () => {
        await logEvent(db, ctx, { action: 'X_DONE', entityType: 'Thing', entityId: 'thing-1' });

        const row = onlyAuditRow();
        expect(row.details).toBe('Context: {"requestId":"req-1"}');
        expect(row.metadataJson).toBeUndefined();
        expect(row.tenantId).toBe('tenant-1');
        expect(row.userId).toBe('user-1');
        expect(row.entity).toBe('Thing');
        expect(row.entityId).toBe('thing-1');
        expect(row.action).toBe('X_DONE');
        expect(row.requestId).toBe('req-1');
    });

    it('puts the details first and folds the metadata into the context line', async () => {
        await logEvent(db, ctx, {
            action: 'X_DONE',
            entityType: 'Thing',
            entityId: 'thing-1',
            details: 'Did the thing',
            metadata: { count: 2 },
        });

        const row = onlyAuditRow();
        expect(row.details).toBe('Did the thing\n\nContext: {"requestId":"req-1","count":2}');
        expect(row.metadataJson).toEqual({ count: 2 });
    });

    it('stores a copy of the metadata, without what JSON cannot carry', async () => {
        const metadata = { kept: 'yes', dropped: undefined, nested: { n: 1 } };
        await logEvent(db, ctx, {
            action: 'X_DONE',
            entityType: 'Thing',
            entityId: 'thing-1',
            metadata,
        });

        const row = onlyAuditRow();
        expect(row.metadataJson).toEqual({ kept: 'yes', nested: { n: 1 } });
        expect(row.metadataJson).not.toHaveProperty('dropped');
        expect(row.metadataJson).not.toBe(metadata);
        expect(row.metadataJson?.nested).not.toBe(metadata.nested);
    });
});

describe('risk emitters', () => {
    it('a created risk with no category or status publishes null and OPEN', async () => {
        await emitRiskCreated(db, ctx, { id: 'risk-1', title: 'Data loss', score: 12 });

        expect(onlyAuditRow().details).toMatch(/^Created risk: Data loss \(score: 12\)\n\n/);
        const event = onlyAutomationEvent();
        expect(event).toEqual({
            event: 'RISK_CREATED',
            entityType: 'Risk',
            entityId: 'risk-1',
            actorUserId: 'user-1',
            data: { title: 'Data loss', score: 12, category: null, status: 'OPEN' },
        });
    });

    it('a created risk keeps the category and status it was given', async () => {
        await emitRiskCreated(db, ctx, {
            id: 'risk-1',
            title: 'Data loss',
            score: 12,
            category: 'Operational',
            status: 'MITIGATING',
        });

        expect(onlyAutomationEvent().data).toEqual({
            title: 'Data loss',
            score: 12,
            category: 'Operational',
            status: 'MITIGATING',
        });
    });

    it('an update names the fields that changed', async () => {
        await emitRiskUpdated(db, ctx, 'risk-1', { title: 'New', likelihood: 3 });

        expect(onlyAuditRow().details).toMatch(/^Updated risk fields: title, likelihood\n\n/);
        expect(onlyAutomationEvent().data).toEqual({ changedFields: ['title', 'likelihood'] });
    });

    it('a status change records both statuses', async () => {
        await emitRiskStatusChanged(db, ctx, 'risk-1', 'OPEN', 'CLOSED');

        expect(onlyAuditRow().details).toMatch(/^Status changed from OPEN to CLOSED\n\n/);
        const event = onlyAutomationEvent();
        expect(event.event).toBe('RISK_STATUS_CHANGED');
        expect(event.data).toEqual({ fromStatus: 'OPEN', toStatus: 'CLOSED' });
    });

    it('a linked control reads "linked to" the risk', async () => {
        await emitRiskControlsMapped(db, ctx, 'risk-1', 'control-9', 'LINKED');

        const row = onlyAuditRow();
        expect(row.entity).toBe('RiskControl');
        expect(row.details).toMatch(/^Control control-9 linked to risk\n\n/);
        expect(onlyAutomationEvent().data).toEqual({ controlId: 'control-9', action: 'LINKED' });
    });

    it('an unlinked control reads "unlinked from" the risk', async () => {
        await emitRiskControlsMapped(db, ctx, 'risk-1', 'control-9', 'UNLINKED');

        expect(onlyAuditRow().details).toMatch(/^Control control-9 unlinked from risk\n\n/);
        expect(onlyAutomationEvent().data).toEqual({ controlId: 'control-9', action: 'UNLINKED' });
    });
});

describe('control-test emitters', () => {
    it('a created plan names its control', async () => {
        await emitTestPlanCreated(db, ctx, { id: 'plan-1', name: 'Quarterly', controlId: 'control-1' });

        expect(onlyAuditRow().details).toMatch(
            /^Created test plan "Quarterly" for control control-1\n\n/,
        );
        expect(onlyAutomationEvent()).toEqual({
            event: 'TEST_PLAN_CREATED',
            entityType: 'ControlTestPlan',
            entityId: 'plan-1',
            actorUserId: 'user-1',
            data: { name: 'Quarterly', controlId: 'control-1' },
        });
    });

    it('an updated plan names the fields that changed', async () => {
        await emitTestPlanUpdated(db, ctx, 'plan-1', { frequency: 'MONTHLY' });

        expect(onlyAuditRow().details).toMatch(/^Updated test plan fields: frequency\n\n/);
        expect(onlyAutomationEvent().data).toEqual({ changedFields: ['frequency'] });
    });

    it('the bulk path publishes PAUSED for a move into PAUSED, and writes no audit row', async () => {
        await emitTestPlanStatusAutomationEvent(ctx, 'plan-1', 'ACTIVE', 'PAUSED');

        expect(mockAppendAuditEntry).not.toHaveBeenCalled();
        const event = onlyAutomationEvent();
        expect(event.event).toBe('TEST_PLAN_PAUSED');
        expect(event.data).toEqual({ fromStatus: 'ACTIVE', toStatus: 'PAUSED' });
    });

    it('the bulk path publishes RESUMED for a move out of PAUSED', async () => {
        await emitTestPlanStatusAutomationEvent(ctx, 'plan-1', 'PAUSED', 'ACTIVE');

        expect(onlyAutomationEvent().event).toBe('TEST_PLAN_RESUMED');
    });

    it('the bulk path publishes nothing for a move that is neither', async () => {
        await emitTestPlanStatusAutomationEvent(ctx, 'plan-1', 'ACTIVE', 'ARCHIVED');

        expect(mockEmitAutomationEvent).not.toHaveBeenCalled();
        expect(mockAppendAuditEntry).not.toHaveBeenCalled();
    });

    it('a plan paused one at a time is audited and published as PAUSED', async () => {
        await emitTestPlanStatusChanged(db, ctx, 'plan-1', 'ACTIVE', 'PAUSED');

        const row = onlyAuditRow();
        expect(row.action).toBe('TEST_PLAN_PAUSED');
        expect(row.details).toMatch(/^Test plan status changed from ACTIVE to PAUSED\n\n/);
        expect(onlyAutomationEvent().event).toBe('TEST_PLAN_PAUSED');
    });

    it('a plan resumed one at a time is audited and published as RESUMED', async () => {
        await emitTestPlanStatusChanged(db, ctx, 'plan-1', 'PAUSED', 'ACTIVE');

        expect(onlyAuditRow().action).toBe('TEST_PLAN_RESUMED');
        expect(onlyAutomationEvent().data).toEqual({ fromStatus: 'PAUSED', toStatus: 'ACTIVE' });
    });

    it('a created run names its plan', async () => {
        await emitTestRunCreated(db, ctx, { id: 'run-1', testPlanId: 'plan-1' });

        expect(onlyAuditRow().details).toMatch(/^Created test run for plan plan-1\n\n/);
        expect(onlyAutomationEvent().data).toEqual({ testPlanId: 'plan-1' });
    });

    it('a completed run records its result as metadata', async () => {
        await emitTestRunCompleted(db, ctx, { id: 'run-1', result: 'PASS', testPlanId: 'plan-1' });

        const row = onlyAuditRow();
        expect(row.details).toMatch(/^Test run completed with result: PASS\n\n/);
        expect(row.metadataJson).toEqual({ result: 'PASS', testPlanId: 'plan-1' });
        expect(onlyAutomationEvent().data).toEqual({ testPlanId: 'plan-1', result: 'PASS' });
    });

    it('a failed run with a finding names it', async () => {
        await emitTestRunFailed(db, ctx, { id: 'run-1', findingSummary: 'MFA not enforced' });

        expect(onlyAuditRow().details).toMatch(/^Test run FAILED: MFA not enforced\n\n/);
        expect(onlyAutomationEvent().data).toEqual({ findingSummary: 'MFA not enforced' });
    });

    it('a failed run with no finding says only that it failed', async () => {
        await emitTestRunFailed(db, ctx, { id: 'run-1' });

        expect(onlyAuditRow().details).toMatch(/^Test run FAILED\n\n/);
        expect(onlyAutomationEvent().data).toEqual({ findingSummary: null });
    });

    it('a failed run with an empty finding says only that it failed', async () => {
        await emitTestRunFailed(db, ctx, { id: 'run-1', findingSummary: '' });

        expect(onlyAuditRow().details).toMatch(/^Test run FAILED\n\n/);
        expect(onlyAutomationEvent().data).toEqual({ findingSummary: '' });
    });

    it('linked evidence names its kind and run', async () => {
        await emitTestEvidenceLinked(db, ctx, { id: 'link-1', testRunId: 'run-1', kind: 'FILE' });

        expect(onlyAuditRow().details).toMatch(/^FILE evidence linked to test run run-1\n\n/);
        expect(onlyAutomationEvent().data).toEqual({ testRunId: 'run-1', kind: 'FILE' });
    });

    it('an unlink records what it destroyed when told', async () => {
        await emitTestEvidenceUnlinked(db, ctx, 'link-1', 'run-1', {
            kind: 'FILE',
            fileId: 'file-1',
            sha256Hash: 'abc123',
        });

        expect(onlyAuditRow().detailsJson).toEqual({
            category: 'relationship',
            testRunId: 'run-1',
            destroyedLink: { kind: 'FILE', fileId: 'file-1', sha256Hash: 'abc123' },
        });
        expect(onlyAutomationEvent().data).toEqual({ testRunId: 'run-1' });
    });

    it('an unlink with nothing destroyed records only the run', async () => {
        await emitTestEvidenceUnlinked(db, ctx, 'link-1', 'run-1');

        const row = onlyAuditRow();
        expect(row.detailsJson).toEqual({ category: 'relationship', testRunId: 'run-1' });
        expect(row.details).toMatch(/^Evidence unlinked from test run run-1\n\n/);
    });
});
