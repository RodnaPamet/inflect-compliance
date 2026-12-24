/**
 * The legacy reconciliation's two entry points at their edges: a request whose
 * snapshot, job and requester carry no ids records nulls rather than
 * undefined, and a job over a snapshot this tenant does not hold records its
 * refusal under the trigger it was given and never reaches adjudication.
 */
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb),
}));
jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: (...a: unknown[]) => mockEnqueue(...a) }));
jest.mock('@/app-layer/events/audit', () => ({ logEvent: (...a: unknown[]) => mockLogEvent(...a) }));
jest.mock('@/app-layer/context-system', () => ({
    buildSystemContext: () => mockSystemCtx.current,
}));
jest.mock('@/lib/observability/logger', () => ({
    logger: { info: jest.fn(), warn: (...a: unknown[]) => mockWarn(...a), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@/lib/observability/integration-metrics', () => ({
    recordLegacyReconcileRefused: (...a: unknown[]) => mockRefused(...a),
    recordLegacyReconcileOutcomes: jest.fn(),
    recordLegacyAliasesSuspended: jest.fn(),
}));
jest.mock('@/app-layer/usecases/legacy-adjudication', () => ({
    adjudicateResidue: (...a: unknown[]) => mockAdjudicate(...a),
}));
jest.mock('@/app-layer/integrations/bootstrap', () => ({}));

import { requestLegacyReconcile, runLegacyReconcileJob } from '@/app-layer/usecases/legacy-reconcile';
import type { RequestContext } from '@/app-layer/types';
import { makeRequestContext } from '../helpers/make-context';

const mockDb = {
    legacyAccessSnapshot: { findFirst: jest.fn() },
    integrationExecution: { create: jest.fn(), update: jest.fn() },
};
const mockEnqueue = jest.fn();
const mockLogEvent = jest.fn();
const mockWarn = jest.fn();
const mockRefused = jest.fn();
const mockAdjudicate = jest.fn();
const mockSystemCtx: { current: RequestContext } = { current: makeRequestContext('ADMIN') };

beforeEach(() => {
    jest.clearAllMocks();
    mockLogEvent.mockResolvedValue(undefined);
    mockSystemCtx.current = makeRequestContext('ADMIN', { tenantId: 'tenant-1' });
});

describe('requestLegacyReconcile', () => {
    it('records null for a snapshot with no connection, a job with no id and a caller with no user', async () => {
        mockDb.legacyAccessSnapshot.findFirst.mockResolvedValue({ id: 'snap-1', connectionId: null });
        mockEnqueue.mockResolvedValue({ id: undefined });
        const ctx = makeRequestContext('OWNER', { userId: undefined });

        const result = await requestLegacyReconcile(ctx, 'snap-1');

        expect(result).toEqual({ jobId: undefined });
        const entry = mockLogEvent.mock.calls[0][2] as { detailsJson: Record<string, unknown> };
        expect(entry.detailsJson).toEqual(
            expect.objectContaining({ snapshotId: 'snap-1', connectionId: null, jobId: null, requestedByUserId: null }),
        );
    });
});

describe('runLegacyReconcileJob', () => {
    it('records a refusal under the trigger it was given and adjudicates nothing', async () => {
        mockDb.legacyAccessSnapshot.findFirst.mockResolvedValue(null);
        mockDb.integrationExecution.create.mockResolvedValue({ id: 'exec-1' });
        mockDb.integrationExecution.update.mockResolvedValue({});

        const result = await runLegacyReconcileJob({
            tenantId: 'tenant-1',
            snapshotId: 'snap-missing',
            triggeredBy: 'schedule',
        });

        expect(result).toEqual(
            expect.objectContaining({ executionId: 'exec-1', status: 'REFUSED', refusal: 'SNAPSHOT_NOT_FOUND', resolved: 0 }),
        );
        const created = mockDb.integrationExecution.create.mock.calls[0][0] as { data: { triggeredBy: string } };
        expect(created.data.triggeredBy).toBe('schedule');
        const updated = mockDb.integrationExecution.update.mock.calls[0][0] as { data: { status: string; errorMessage: string } };
        expect(updated.data).toEqual(expect.objectContaining({ status: 'PARTIAL', errorMessage: 'SNAPSHOT_NOT_FOUND' }));
        expect(mockRefused).toHaveBeenCalledWith(expect.objectContaining({ reason: 'SNAPSHOT_NOT_FOUND' }));
        expect(mockAdjudicate).not.toHaveBeenCalled();
    });
});
