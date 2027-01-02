/**
 * Unit coverage for the job executor registry.
 *
 * Exercises the registry's dispatch/lookup layer without running each
 * heavy executor body: registration (+ duplicate-throw), unknown-job
 * failure result, the catch/fault-isolation branch, the pure
 * `health-check` executor (which has no dynamic import), and the
 * lookup helpers (`getExecutor` / `has` / `listRegistered` / `size` /
 * `_reset`).
 */
import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import type { JobRunResult } from '@/app-layer/jobs/types';
import {
    IntegrationAuthError,
    IntegrationRateLimitedError,
} from '@/app-layer/integrations/http-resilience';

// ── Mock the heavy job modules behind the uniform `{ result }` executors
// so we can drive their closure bodies through `execute` without loading
// Prisma / integration SDKs. Each returns a minimal successful result. ──
const RESULT: JobRunResult = {
    jobName: 'mock',
    jobRunId: 'mock-run',
    success: true,
    startedAt: new Date().toISOString(),
    completedAt: new Date().toISOString(),
    durationMs: 1,
    itemsScanned: 0,
    itemsActioned: 0,
    itemsSkipped: 0,
};
jest.mock('@/app-layer/jobs/vendor-renewal-check', () => ({
    runVendorRenewalCheck: jest.fn(async () => ({ result: RESULT })),
}));
jest.mock('@/app-layer/jobs/deadline-monitor', () => ({
    runDeadlineMonitor: jest.fn(async () => ({ result: RESULT })),
}));
jest.mock('@/app-layer/jobs/evidence-expiry-monitor', () => ({
    runEvidenceExpiryMonitor: jest.fn(async () => ({ result: RESULT })),
}));
jest.mock('@/app-layer/jobs/notification-dispatch', () => ({
    runNotificationDispatch: jest.fn(async () => ({ result: RESULT })),
}));
jest.mock('@/app-layer/jobs/snapshot', () => ({
    runSnapshotJob: jest.fn(async () => ({ result: RESULT })),
}));
jest.mock('@/app-layer/jobs/sla-monitor', () => ({
    runSlaMonitorJob: jest.fn(async () => ({ result: RESULT })),
}));
jest.mock('@/app-layer/jobs/rule-chain-dispatch', () => ({
    runRuleChainDispatch: jest.fn(async () => ({ result: RESULT })),
}));
jest.mock('@/app-layer/jobs/subflow-dispatcher', () => ({
    runSubflowDispatch: jest.fn(async () => ({ result: RESULT })),
}));
jest.mock('@/app-layer/jobs/schedule-trigger-sweep', () => ({
    runScheduleTriggerSweep: jest.fn(async () => ({ result: RESULT })),
}));
jest.mock('@/app-layer/jobs/compliance-digest', () => ({
    runComplianceDigest: jest.fn(async () => ({ result: RESULT })),
}));
jest.mock('@/app-layer/jobs/control-test-runner', () => ({
    controlTestRunnerExecutor: jest.fn(async () => RESULT),
}));

// ── Integration jobs whose usecases CATCH their own failures and report them
// as `status: 'ERROR'` in the result rather than throwing. Mocked so the
// success-mapping in `makeResult` can be driven per status. ──
jest.mock('@/app-layer/jobs/identity-sync', () => ({
    runIdentitySyncJob: jest.fn(async () => ({
        executionId: 'e0', status: 'PASSED', upserted: 0, deprovisioned: 0,
    })),
    runIdentitySyncDispatch: jest.fn(async () => ({ connections: 0, dispatched: 0 })),
}));
jest.mock('@/app-layer/jobs/aws-posture-collect', () => ({
    runAwsPostureCollectJob: jest.fn(async () => ({
        executionId: 'e0', status: 'PASSED', counts: null, evidenceCreated: 0,
    })),
}));

// ── makeResult-wrapper executors: mock each job module's return with the
// exact shape its closure reads, so the wrapper body runs end-to-end. ──
jest.mock('@/lib/prisma', () => ({ prisma: {} }));
// Mocked for the same reason every other collaborator here is: this suite
// proves the makeResult WRAPPER, against `prisma: {}`. The purge is the one
// data-lifecycle step that reaches for raw SQL (`$queryRawUnsafe` over
// pg_constraint, to order deletes by FK depth), so on an empty prisma it
// throws `raw.$queryRawUnsafe is not a function` and the wrapper faithfully
// reports success:false. The purge's own behaviour is proved in
// tests/unit/tenant-purge.test.ts against a real schema.
jest.mock('@/app-layer/usecases/tenant-purge', () => ({
    purgeSoftDeletedTenants: jest.fn(async () => []),
}));
// Uploads in pieces. Both are proved against a real schema and both stores in
// tests/integration/uploads-in-pieces.test.ts.
jest.mock('@/app-layer/services/stored-upload-sweep', () => ({
    sweepStoredUploads: jest.fn(async () => ({ expired: 0 })),
}));
// Proved against a real schema in tests/integration/audit-dataset-import.test.ts.
jest.mock('@/app-layer/jobs/audit-dataset-import', () => ({ runAuditDatasetImportJob: jest.fn() }));
jest.mock('@/app-layer/jobs/audit-dataset-summarise', () => ({ runAuditDatasetSummariseJob: jest.fn() }));
jest.mock('@/app-layer/services/audit-dataset-sweep', () => ({ sweepDatasets: jest.fn(async () => ({ askedAgain: 2, cleared: 1, notCleared: 1 })) }));
jest.mock('@/app-layer/services/archive-import-sweep', () => ({ sweepArchiveImports: jest.fn(async () => ({ askedAgain: 0 })) }));
// Proved against a real schema in tests/integration/person-exports.test.ts.
jest.mock('@/app-layer/usecases/person-export/person-exports', () => ({ expirePersonExports: jest.fn(async () => ({ expired: 0, discarded: 0 })) }));
jest.mock('@/app-layer/jobs/stored-upload-finish', () => ({ runStoredUploadFinishJob: jest.fn() }));
// Step 5c (#4166): data-lifecycle retries the Managed Agents clean-ups and runs
// the reconciliation (failed deletes, #5843, and lost deletes). Both are proved against a real schema and a
// faux workspace in tests/integration/managed-agents-cleanup.test.ts.
jest.mock('@/app-layer/usecases/managed-agents-cleanup', () => ({
    retryOpenManagedAgentsCleanups: jest.fn(async () => ({ attempted: 0, done: 0, abandoned: 0, open: 0 })),
    reconcileLostSessionDeletes: jest.fn(async () => ({ checked: 0, lost: 0, deleted: 0, failed: 0, retried: 0, retriedDeleted: 0, retriedLeft: 0 })),
}));
// data-lifecycle seals webhook rules stored before their address was encrypted;
// the sweep has its own integration test.
jest.mock('@/app-layer/automation/webhook-backfill', () => ({
    sealWebhookRules: jest.fn().mockResolvedValue({ scanned: 0, sealed: 0, skipped: 0, failedTenants: 0 }),
}));
// Agent 365 Step 5a: data-lifecycle sweeps expired Work IQ tokens; the sweep is
// proved against a real schema in tests/integration/agent-365-work-iq-token.test.ts.
jest.mock('@/app-layer/usecases/agent-365-work-iq', () => ({
    deleteExpiredWorkIqTokens: jest.fn(async () => 0),
}));
// Step 5b2: and expired Work IQ tool lists, proved in
// tests/integration/agent-365-work-iq-tool-review.test.ts.
jest.mock('@/app-layer/usecases/agent-365-work-iq-tool-review', () => ({
    deleteExpiredWorkIqToolLists: jest.fn(async () => 0),
}));
jest.mock('@/app-layer/jobs/nvd-cve-sync', () => ({
    runNvdCveSync: jest.fn(async () => ({
        fetched: 0, upserted: 0, skipped: 0, matched: 0, windowStart: 'a', windowEnd: 'b',
    })),
}));
jest.mock('@/app-layer/jobs/automation-runner', () => ({
    runScheduledAutomations: jest.fn(async () => ({
        totalDue: 0, executed: 0, skipped: 0, passed: 0, failed: 0, errors: [], dryRun: false,
    })),
}));
jest.mock('@/app-layer/jobs/dailyEvidenceExpiry', () => {
    const sweep = { tasksCreated: 0, skippedDuplicate: 0, scanned: 0 };
    return {
        runDailyEvidenceExpiryNotifications: jest.fn(async () => ({
            sweeps: { days30: { ...sweep }, days7: { ...sweep }, days1: { ...sweep } },
            outbox: {},
        })),
    };
});
jest.mock('@/app-layer/jobs/data-lifecycle', () => ({
    purgeSoftDeletedOlderThan: jest.fn(async () => [{ scanned: 0, purged: 0, failed: 0 }]),
    purgeExpiredEvidenceOlderThan: jest.fn(async () => ({ scanned: 0, purged: 0, failed: 0 })),
    // #2843 finding 27's step. Absent, this factory was a SUBSET of the module
    // and the failure surfaced as `purgeIdentityArtefactsOlderThan is not a
    // function` thrown from the executor — a defect reported against the code
    // under test rather than against the fixture that caused it (#2897).
    purgeIdentityArtefactsOlderThan: jest.fn(async () => [
        { model: 'IdentityWriteJournal', scanned: 0, purged: 0, dryRun: false },
        { model: 'IntegrationExecution', scanned: 0, purged: 0, dryRun: false },
    ]),
    purgeIntegrationWebhookEventsOlderThan: jest.fn(async () => [
        { model: 'IntegrationWebhookEvent', scanned: 0, purged: 0, blocked: 0, dryRun: false },
        { model: 'IntegrationWebhookEvent:UNVERIFIED', scanned: 0, purged: 0, blocked: 0, dryRun: false },
    ]),
    // #3317's step, and the SAME class of omission as the one above: without
    // it this factory is a subset again and the executor throws
    // `purgeLegacyAccessSnapshotsOlderThan is not a function`, reported as a
    // `success: false` from the wrapper rather than as a missing fixture key.
    // That is how it was found — a red shard on the pull request that added
    // the purge, not a red unit test naming the mock.
    purgeLegacyAccessSnapshotsOlderThan: jest.fn(async () => [
        { model: 'LegacyAccessSnapshot', scanned: 0, purged: 0, dryRun: false },
        { model: 'LegacyAccount', scanned: 0, purged: 0, dryRun: false },
    ]),
    // Agent memory, Step 8: memories expired or replaced past the keep period.
    purgeRetiredAgentMemories: jest.fn(async () => [
        { model: 'AgentMemory:EXPIRED', scanned: 0, purged: 0, blocked: 0, dryRun: false },
        { model: 'AgentMemory:REPLACED', scanned: 0, purged: 0, blocked: 0, dryRun: false },
    ]),
    // An audit client's files past the period its firm set.
    purgeClientFilesPastPeriod: jest.fn(async () => [
        { model: 'AuditEvidenceRequestClientItem', scanned: 0, purged: 0, blocked: 0, failed: 0, dryRun: false },
        { model: 'AuditEvidenceRequestTemplate', scanned: 0, purged: 0, blocked: 0, failed: 0, dryRun: false },
    ]),
    // Stored files whose bytes a request could not delete.
    finishFileReleases: jest.fn(async () => ({ deleted: 0, held: 0, failed: 0 })),
    releaseAbandonedUploads: jest.fn(async () => ({ deleted: 0, held: 0, failed: 0 })),
    purgeExpiredAssistantChats: jest.fn(async () => ({ model: 'AssistantChat', scanned: 0, purged: 0, blocked: 0, dryRun: false })),
    purgeTrustCenterAgentVisitsOlderThan: jest.fn(async () => (
        { model: 'TrustCenterAgentVisitDay', scanned: 0, purged: 0, blocked: 0, dryRun: false }
    )),
    runRetentionSweep: jest.fn(async () => [{ scanned: 0, expired: 0 }]),
}));
jest.mock('@/app-layer/jobs/policyReviewReminder', () => ({
    processOverdueReminders: jest.fn(async () => ({ processed: 0, policies: [] })),
}));
jest.mock('@/app-layer/jobs/access-review-reminder', () => ({
    processAccessReviewReminders: jest.fn(async () => ({
        scanned: 0, enqueued: 0, skippedDuplicate: 0, skippedNoEmail: 0, skippedReviewerNotMember: 0, skippedComplete: 0,
    })),
}));
jest.mock('@/app-layer/jobs/access-review-overdue-escalation', () => ({
    processAccessReviewOverdueEscalation: jest.fn(async () => ({
        scanned: 0, enqueued: 0, skippedDuplicate: 0, skippedNoAdminEmail: 0, skippedComplete: 0,
    })),
}));
jest.mock('@/app-layer/jobs/exception-expiry-monitor', () => ({
    runExceptionExpiryMonitor: jest.fn(async () => ({
        scanned: 0, enqueued: 0, skippedDuplicate: 0, skippedNoEmail: 0, skippedNoRecipient: 0,
    })),
}));
jest.mock('@/app-layer/jobs/task-due-notification', () => ({
    processTaskDueNotifications: jest.fn(async () => ({
        scanned: 0, created: 0, skippedDuplicate: 0, byWindow: {},
    })),
}));
jest.mock('@/app-layer/jobs/evidence-request-due-notification', () => ({
    processEvidenceRequestDueNotifications: jest.fn(async () => ({
        scanned: 0, created: 0, skippedDuplicate: 0, byWindow: {},
    })),
}));
jest.mock('@/app-layer/jobs/retention', () => ({
    runEvidenceRetentionSweep: jest.fn(async () => ({
        scanned: 0, archived: 0, expired: 0, dryRun: false,
    })),
}));
jest.mock('@/app-layer/jobs/sync-pull', () => ({
    runSyncPull: jest.fn(async () => undefined),
}));
jest.mock('@/app-layer/jobs/key-rotation', () => ({
    runKeyRotation: jest.fn(async () => ({
        totalScanned: 0, totalRewritten: 0, tenantId: 't', dekRewrapped: true,
        dekRewrapError: null, perField: {}, totalErrors: 0, jobRunId: 'j',
    })),
}));
jest.mock('@/app-layer/jobs/tenant-dek-rotation', () => ({
    runTenantDekRotation: jest.fn(async () => ({
        totalScanned: 0, totalRewritten: 0, totalSkipped: 0, tenantId: 't',
        previousEncryptedDekCleared: true, previousDekHeldUntil: null,
        perField: {}, totalErrors: 0, jobRunId: 'j',
    })),
    resumeHeldDekRotations: jest.fn(async () => ({ due: 0, enqueued: 0 })),
}));
jest.mock('@/app-layer/jobs/automation-event-dispatch', () => ({
    runAutomationEventDispatch: jest.fn(async () => ({
        rulesConsidered: 0, executionsCreated: 0, executionsSkippedDuplicate: 0,
        executionsSkippedFilter: 0, tenantId: 't', event: 'e', rulesMatched: 0,
        executionsFailed: 0, jobRunId: 'j',
    })),
}));
jest.mock('@/app-layer/jobs/control-test-scheduler', () => ({
    runControlTestScheduler: jest.fn(async () => ({
        totalDue: 0, enqueued: 0, skippedClaimRace: 0, skippedInvalidSchedule: 0,
        bootstrapped: 0, enqueueFailures: 0, dryRun: false, jobRunId: 'j',
    })),
}));
jest.mock('@/app-layer/jobs/evidence-import', () => ({ runEvidenceImport: jest.fn(async () => ({ outcome: 'DONE', entries: 0, imported: 0, leftOut: 0 })) }));
jest.mock('@/app-layer/jobs/nis2-external-unpack', () => ({ runNis2ExternalUnpackJob: jest.fn() }));
jest.mock('@/app-layer/jobs/sharepoint-delta-sync', () => ({
    runSharePointDeltaSyncJob: jest.fn(async () => ({ drivesSynced: 0, reimported: 0, staled: 0 })),
    runSharePointDeltaSyncDispatch: jest.fn(async () => ({ connections: 0, dispatched: 0, failed: 0, unroutable: [] })),
}));
jest.mock('@/app-layer/jobs/sharepoint-policy-jobs', () => ({
    runSharePointPolicyPull: jest.fn(async () => ({ pulled: true })),
    runSharePointSubscriptionRenew: jest.fn(async () => ({ subscriptions: 0, renewed: 0 })),
}));
jest.mock('@/app-layer/jobs/report-delivery-jobs', () => ({
    runReportDelivery: jest.fn(async () => ({
        due: 0, generated: 0, delivered: 0, pushed: 0, failed: 0,
    })),
}));
jest.mock('@/app-layer/jobs/risk-appetite-jobs', () => ({
    runRiskAppetiteMonitor: jest.fn(async () => ({ scanned: 0, newBreaches: 0, tenants: 0, resolved: 0 })),
}));
jest.mock('@/app-layer/jobs/risk-snapshot-jobs', () => ({
    runRiskSnapshot: jest.fn(async () => ({ scanned: 0, riskSnapshots: 0, tenants: 0, pruned: 0 })),
}));
jest.mock('@/app-layer/jobs/dau-mau-aggregator', () => ({
    runDauMauAggregation: jest.fn(async () => ({ dailyTotal: 0, monthlyTotal: 0, daily: {}, monthly: {} })),
}));
jest.mock('@/app-layer/jobs/onboarding-abandonment-sweep', () => ({
    runOnboardingAbandonmentSweep: jest.fn(async () => ({ scanned: 0, abandoned: 0, byStep: {} })),
}));
jest.mock('@/app-layer/jobs/external-write-dispatch', () => ({
    runExternalWriteDispatchJob: jest.fn(async () => ({
        tenants: 0, scanned: 0, applied: 0, refused: 0, indeterminate: 0, inFlight: 0, accepted: 0,
        reconcile: { scanned: 0, promoted: 0, notYet: 0, unreadable: 0, unverifiable: 0, indeterminate: 0 },
        expiry: { scanned: 0, confirmedExpired: 0, raised: 0, alreadyRaised: 0, unreadable: 0, raiseFailed: 0 },
        failedTenantPasses: 0,
    })),
}));
jest.mock('@/app-layer/jobs/incident-notification-deadlines', () => ({
    processIncidentNotificationDeadlines: jest.fn(async () => ({
        scanned: 0, becameDue: 0, becameOverdue: 0, notified: 0, capped: 0,
    })),
}));

// Loosely-typed view so we can register/execute synthetic job names
// (the public API is generic over the closed `JobName` union).
const reg = executorRegistry as unknown as {
    register(name: string, fn: () => Promise<JobRunResult>): void;
    execute(name: string, payload: unknown, ctx?: { neverRanBefore?: boolean }): Promise<JobRunResult>;
    getExecutor(name: string): unknown;
    has(name: string): boolean;
    listRegistered(): string[];
    size: number;
    _reset(): void;
};

describe('executorRegistry — default registrations', () => {
    it('auto-registers the built-in executors at import time', () => {
        expect(reg.size).toBeGreaterThan(20);
        const names = reg.listRegistered();
        expect(names).toContain('health-check');
        expect(names).toContain('nvd-cve-sync');
        expect(names).toContain('automation-runner');
        expect(names).toContain('incident-notification-deadlines');
    });

    it('has() / getExecutor() resolve known + unknown names', () => {
        expect(reg.has('health-check')).toBe(true);
        expect(reg.has('definitely-not-a-job')).toBe(false);
        expect(reg.getExecutor('health-check')).toBeInstanceOf(Function);
        expect(reg.getExecutor('definitely-not-a-job')).toBeUndefined();
    });

    it('a virus re-scan an earlier version left in the queue has no executor, and fails quietly', async () => {
        // The worker skips a job `has()` denies (scripts/worker.ts), so it is
        // completed and never retried; asking for it anyway throws nothing.
        expect(reg.has('av-rescan')).toBe(false);
        await expect(reg.execute('av-rescan', { tenantId: 't-1' })).resolves.toMatchObject({ success: false });
    });
});

describe('executorRegistry.execute — dispatch + fault isolation', () => {
    it('runs the pure health-check executor and defaults the message to "pong"', async () => {
        const enqueuedAt = new Date().toISOString();
        const result = await reg.execute('health-check', { enqueuedAt });
        expect(result.success).toBe(true);
        expect(result.jobName).toBe('health-check');
        expect(result.jobRunId).toBeTruthy();
        expect(result.details?.message).toBe('pong');
        expect(result.details?.enqueuedAt).toBe(enqueuedAt);
        expect(typeof result.durationMs).toBe('number');
    });

    it('passes through an explicit health-check message', async () => {
        const result = await reg.execute('health-check', {
            enqueuedAt: new Date().toISOString(),
            message: 'custom-ping',
        });
        expect(result.details?.message).toBe('custom-ping');
    });

    it('returns a failure result (not a throw) for an unknown job', async () => {
        const result = await reg.execute('totally-unknown-job', {});
        expect(result.success).toBe(false);
        expect(result.jobName).toBe('totally-unknown-job');
        expect(result.errorMessage).toMatch(/no executor registered/i);
        expect(result.durationMs).toBe(0);
        expect(result.itemsScanned).toBe(0);
    });

    it('catches an executor throw and returns a failure result', async () => {
        reg.register('unit-throwing-job', async () => {
            throw new Error('boom from executor');
        });
        const result = await reg.execute('unit-throwing-job', {});
        expect(result.success).toBe(false);
        expect(result.jobName).toBe('unit-throwing-job');
        expect(result.errorMessage).toBe('boom from executor');
        expect(typeof result.durationMs).toBe('number');
    });

    it('catches a non-Error throw and stringifies it', async () => {
        reg.register('unit-string-throw-job', async () => {
            throw 'plain string failure';
        });
        const result = await reg.execute('unit-string-throw-job', {});
        expect(result.success).toBe(false);
        expect(result.errorMessage).toBe('plain string failure');
    });

    // ── Queue-retry suppression ──────────────────────────────────────────
    // This catch block is the single funnel for every executor throw, which
    // makes it the only place that can decide whether BullMQ re-runs the job.
    // Getting it wrong is invisible in the happy path and expensive in the
    // failure path: `attempts: 3` with 5s exponential backoff turns one
    // throttled sync into three full re-syncs inside ~35 seconds.

    it('flags a rate-limit failure as no-retry', async () => {
        reg.register('unit-throttled-job', async () => {
            throw new IntegrationRateLimitedError('https://okta.example.com/x', 600_000);
        });
        const result = await reg.execute('unit-throttled-job', {});

        expect(result.success).toBe(false);
        // Still a recorded failure — the bypass suppresses the RETRY, not the
        // failure. A silently-succeeding throttle would be worse than the bug.
        expect(result.noRetry).toBe(true);
    });

    it('flags a revoked credential as no-retry', async () => {
        reg.register('unit-revoked-job', async () => {
            throw new IntegrationAuthError(401, 'https://graph.microsoft.com/v1.0/users');
        });
        const result = await reg.execute('unit-revoked-job', {});

        expect(result.success).toBe(false);
        expect(result.noRetry).toBe(true);
    });

    it('leaves an ordinary failure retryable', async () => {
        // The bypass must stay narrow. A transient network fault is exactly
        // what the queue's retry is for, and marking everything no-retry would
        // trade an amplification bug for a durability one.
        reg.register('unit-transient-job', async () => {
            throw new TypeError('fetch failed');
        });
        const result = await reg.execute('unit-transient-job', {});

        expect(result.success).toBe(false);
        expect(result.noRetry).toBeUndefined();
    });
});

describe('audit-dataset-import', () => {
    it.each([
        [{ status: 'COMPLETE' }, { success: true, itemsActioned: 1 }],
        // Refusing a client's bad file is the job done.
        [{ status: 'REFUSED', code: 'HAS_REFUSED_ROWS' }, { success: true, itemsActioned: 1 }],
        [{ status: 'NOT_WAITING' }, { success: true, itemsActioned: 0, itemsSkipped: 1 }],
        [{ status: 'WAITING', waitMs: 30_000 }, { success: true, itemsActioned: 0, itemsSkipped: 1, putBackMs: 30_000 }],
        [{ status: 'FAILED', code: 'AUDIT_CLOSED' }, { success: false, noRetry: true, errorMessage: 'audit-dataset-import: AUDIT_CLOSED' }],
    ])('reports %j', async (outcome, expected) => {
        jest.requireMock('@/app-layer/jobs/audit-dataset-import').runAuditDatasetImportJob.mockResolvedValueOnce(outcome);
        expect(await reg.execute('audit-dataset-import', { tenantId: 't', datasetId: 'd' })).toMatchObject(expected);
    });
});

describe('audit-dataset-summarise', () => {
    it.each([
        [{ status: 'READY' }, { success: true, itemsActioned: 1, itemsSkipped: 0 }],
        [{ status: 'PARTIAL' }, { success: true, itemsActioned: 1, itemsSkipped: 0 }],
        // The dataset was deleted meanwhile, or somebody else made its summaries.
        [{ status: 'STOPPED' }, { success: true, itemsActioned: 0, itemsSkipped: 1 }],
        [{ status: 'NOT_WAITING' }, { success: true, itemsActioned: 0, itemsSkipped: 1 }],
        [{ status: 'WAITING', waitMs: 30_000 }, { success: true, itemsActioned: 0, itemsSkipped: 1, putBackMs: 30_000 }],
        // The sweep asks again, not this job.
        [{ status: 'FAILED', code: 'DOES_NOT_ADD_UP' }, { success: false, noRetry: true, errorMessage: 'audit-dataset-summarise: DOES_NOT_ADD_UP' }],
    ])('reports %j', async (outcome, expected) => {
        jest.requireMock('@/app-layer/jobs/audit-dataset-summarise').runAuditDatasetSummariseJob.mockResolvedValueOnce(outcome);
        expect(await reg.execute('audit-dataset-summarise', { tenantId: 't', datasetId: 'd' })).toMatchObject(expected);
    });
});

describe('stored-upload-finish', () => {
    it.each([
        [{ outcome: 'DONE' }, { success: true, itemsActioned: 1 }],
        [{ outcome: 'NOT_RECEIVED' }, { success: true, itemsActioned: 0 }],
        [{ outcome: 'WAITING', waitMs: 40_000 }, { success: true, itemsActioned: 0, itemsSkipped: 1, putBackMs: 40_000 }],
        [{ outcome: 'FAILED', failureCode: 'NOT_PERMITTED' }, { success: false, noRetry: true, errorMessage: 'stored-upload-finish: NOT_PERMITTED' }],
    ])('reports %j', async (outcome, expected) => {
        jest.requireMock('@/app-layer/jobs/stored-upload-finish').runStoredUploadFinishJob.mockResolvedValueOnce(outcome);
        expect(await reg.execute('stored-upload-finish', { tenantId: 't', uploadId: 'u' })).toMatchObject(expected);
    });
});

describe('a ZIP import', () => {
    const jobs = [
        ['evidence-import', '@/app-layer/jobs/evidence-import', 'runEvidenceImport'],
        ['nis2-external-unpack', '@/app-layer/jobs/nis2-external-unpack', 'runNis2ExternalUnpackJob'],
    ] as const;
    it.each(jobs.flatMap(([name, module, run]) => [
        [name, module, run, { outcome: 'DONE', entries: 5, imported: 3, leftOut: 2 }, { success: true, itemsScanned: 5, itemsActioned: 3, itemsSkipped: 2 }],
        [name, module, run, { outcome: 'WAITING', entries: 0, imported: 0, leftOut: 0, waitMs: 30_000 }, { success: true, putBackMs: 30_000 }],
        [name, module, run, { outcome: 'FAILED', failureCode: 'NO_SPACE', entries: 5, imported: 1, leftOut: 0 }, { success: false, noRetry: true, errorMessage: `${name}: NO_SPACE` }],
    ] as const))('%s: %s %s reports %j', async (name, module, run, outcome, expected) => {
        jest.requireMock(module)[run].mockResolvedValueOnce(outcome);
        expect(await reg.execute(name, { tenantId: 't', importId: 'i', archiveId: 'a' })).toMatchObject(expected);
    });

    it('evidence-import is told whether a worker had the job before', async () => {
        const { runEvidenceImport } = jest.requireMock('@/app-layer/jobs/evidence-import');
        await reg.execute('evidence-import', { tenantId: 't', importId: 'i' }, { neverRanBefore: true });
        await reg.execute('evidence-import', { tenantId: 't', importId: 'i' });
        expect(runEvidenceImport.mock.calls.slice(-2).map((call: unknown[]) => call[1])).toEqual([true, undefined]);
    });
});

describe('data-lifecycle — a record that could not be purged', () => {
    it('runs every later step, then ends as failed without a queue retry', async () => {
        const lifecycle = jest.requireMock('@/app-layer/jobs/data-lifecycle');
        const { purgeSoftDeletedTenants } = jest.requireMock('@/app-layer/usecases/tenant-purge');
        lifecycle.purgeSoftDeletedOlderThan.mockResolvedValueOnce([
            { model: 'Risk', scanned: 3, purged: 2, blocked: 0, failed: 1, dryRun: false },
        ]);
        lifecycle.purgeExpiredEvidenceOlderThan.mockResolvedValueOnce(
            { model: 'Evidence', scanned: 2, purged: 1, blocked: 0, failed: 1, dryRun: false },
        );
        lifecycle.runRetentionSweep.mockClear();
        purgeSoftDeletedTenants.mockClear();

        const result = await reg.execute('data-lifecycle', {});

        expect(lifecycle.runRetentionSweep).toHaveBeenCalledTimes(1);
        expect(purgeSoftDeletedTenants).toHaveBeenCalledTimes(1);
        expect(jest.requireMock('@/app-layer/services/stored-upload-sweep').sweepStoredUploads).toHaveBeenCalledTimes(1);
        expect(jest.requireMock('@/app-layer/services/archive-import-sweep').sweepArchiveImports).toHaveBeenCalledTimes(1);
        expect(jest.requireMock('@/app-layer/usecases/person-export/person-exports').expirePersonExports).toHaveBeenCalledTimes(1);
        expect(result).toMatchObject({ success: false, noRetry: true, itemsActioned: 3 });
        expect(result.errorMessage).toBe('data-lifecycle: 2 record(s) could not be purged');
    });

    it('ends as a success when a record is only held by a child', async () => {
        const lifecycle = jest.requireMock('@/app-layer/jobs/data-lifecycle');
        lifecycle.purgeSoftDeletedOlderThan.mockResolvedValueOnce([
            { model: 'Control', scanned: 1, purged: 0, blocked: 1, failed: 0, dryRun: false },
        ]);
        expect(await reg.execute('data-lifecycle', {})).toMatchObject({ success: true });
    });
});

describe('integration jobs report failure as failure', () => {
    // These usecases CATCH their own provider errors and return
    // `status: 'ERROR'` in a result object rather than throwing. `makeResult`
    // used to hardcode `success: true`, so a sync that failed completely — dead
    // credential, dead network — was recorded by the queue as a success: job
    // metrics clean, BullMQ failed-set empty, alerting silent.

    const reg = executorRegistry as unknown as {
        register(name: string, fn: () => Promise<JobRunResult>): void;
        execute(name: string, payload: unknown): Promise<JobRunResult>;
        _reset(): void;
    };

    it('identity-sync ERROR is a job failure', async () => {
        const { runIdentitySyncJob } = jest.requireMock('@/app-layer/jobs/identity-sync');
        runIdentitySyncJob.mockResolvedValueOnce({
            executionId: 'e1',
            status: 'ERROR',
            upserted: 0,
            deprovisioned: 0,
            errorMessage: 'Integration auth failed (401): https://okta/x',
            noRetry: true,
        });

        const r = await reg.execute('identity-sync', { tenantId: 't1', connectionId: 'c1' });

        expect(r.success).toBe(false);
        expect(r.errorMessage).toContain('401');
        // The classification survives the usecase's catch — without this the
        // queue retries a revoked credential three times in ~35s.
        expect(r.noRetry).toBe(true);
    });

    it('a FAILED compliance verdict is a job SUCCESS', async () => {
        // The sharp one. Posture statuses are PASSED/FAILED/ERROR/NOT_APPLICABLE,
        // and FAILED means the check found a REAL COMPLIANCE GAP — a perfectly
        // successful collection. Mapping success to `status === 'PASSED'` would
        // turn every tenant's genuine findings into retried job failures, which
        // is a worse bug than the one being fixed here.
        const { runAwsPostureCollectJob } = jest.requireMock('@/app-layer/jobs/aws-posture-collect');
        runAwsPostureCollectJob.mockResolvedValueOnce({
            executionId: 'e2',
            status: 'FAILED',
            counts: null,
            evidenceCreated: 0,
        });

        const r = await reg.execute('aws-posture-collect', { tenantId: 't1', connectionId: 'c1' });

        expect(r.success).toBe(true);
        expect(r.noRetry).toBeUndefined();
    });

    it('NOT_APPLICABLE is also a job success', async () => {
        const { runAwsPostureCollectJob } = jest.requireMock('@/app-layer/jobs/aws-posture-collect');
        runAwsPostureCollectJob.mockResolvedValueOnce({
            executionId: 'e3',
            status: 'NOT_APPLICABLE',
            counts: null,
            evidenceCreated: 0,
        });

        expect((await reg.execute('aws-posture-collect', { tenantId: 't1', connectionId: 'c1' })).success).toBe(true);
    });

    it('a truncated enumeration fails LOUDLY but is not retried', async () => {
        // The cap is deterministic: a retry re-enumerates the same too-large
        // directory and truncates at the same point. Three retries would mean
        // three more full 5000-account enumerations for an identical outcome.
        const { runIdentitySyncJob } = jest.requireMock('@/app-layer/jobs/identity-sync');
        runIdentitySyncJob.mockResolvedValueOnce({
            executionId: 'e4',
            status: 'ERROR',
            upserted: 5000,
            deprovisioned: 0,
            errorMessage: 'Partial directory enumeration: hit the 5000-account cap',
            noRetry: true,
        });

        const r = await reg.execute('identity-sync', { tenantId: 't1', connectionId: 'c1' });

        expect(r.success).toBe(false);
        expect(r.noRetry).toBe(true);
    });
});

describe('executorRegistry.execute — result-passthrough executors (mocked deps)', () => {
    const RESULT_JOBS = [
        'vendor-renewal-check',
        'deadline-monitor',
        'evidence-expiry-monitor',
        'notification-dispatch',
        'compliance-snapshot',
        'sla-monitor',
        'rule-chain-dispatch',
        'subflow-dispatch',
        'schedule-trigger-sweep',
        'compliance-digest',
        'control-test-runner',
    ];

    it.each(RESULT_JOBS)('dispatches %s through its closure to a success result', async (name) => {
        const result = await reg.execute(name, {
            tenantId: 't1',
            windows: [],
            categories: [],
            planId: 'p1',
            scheduledForIso: new Date().toISOString(),
        });
        expect(result.success).toBe(true);
    });

    const MAKERESULT_JOBS = [
        'nvd-cve-sync',
        'automation-runner',
        'daily-evidence-expiry',
        'data-lifecycle',
        'policy-review-reminder',
        'access-review-reminder',
        'access-review-overdue-escalation',
        'exception-expiry-monitor',
        'task-due-notification',
        'evidence-request-due-notification',
        'retention-sweep',
        'sync-pull',
        'key-rotation',
        'tenant-dek-rotation',
        'automation-event-dispatch',
        'control-test-scheduler',
        'evidence-import',
        'sharepoint-delta-sync',
        'sharepoint-delta-sync-dispatch',
        'sharepoint-policy-pull',
        'sharepoint-subscription-renew',
        'report-delivery',
        'risk-appetite-monitor',
        'risk-snapshot',
        'dau-mau-aggregator',
        'onboarding-abandonment-sweep',
        'incident-notification-deadlines',
    ];

    it.each(MAKERESULT_JOBS)('runs the %s makeResult wrapper end-to-end', async (name) => {
        const result = await reg.execute(name, {
            tenantId: 't1',
            enqueuedAt: new Date().toISOString(),
            mappingKey: { provider: 'p', remoteEntityType: 'r' },
            initiatedByUserId: 'u1',
            requestId: 'rq1',
            batchSize: 10,
            connectionId: 'c1',
            policyId: 'pol1',
            date: undefined,
            nowIso: new Date().toISOString(),
        });
        expect(result.success).toBe(true);
        expect(result.jobName).toBe(name);
    });

    it('data-lifecycle finishes the stored-file deletions left owed, and not on a dry run', async () => {
        const { finishFileReleases } = jest.requireMock('@/app-layer/jobs/data-lifecycle') as { finishFileReleases: jest.Mock };
        finishFileReleases.mockClear();
        await reg.execute('data-lifecycle', { tenantId: 't1', dryRun: true });
        expect(finishFileReleases).not.toHaveBeenCalled();
        const result = await reg.execute('data-lifecycle', { tenantId: 't1' });
        expect(finishFileReleases).toHaveBeenCalledWith({ tenantId: 't1' });
        expect(result.details).toMatchObject({ fileReleases: { deleted: 0, held: 0, failed: 0 } });
    });

    it('data-lifecycle releases the uploads that never finished, and not on a dry run', async () => {
        const { releaseAbandonedUploads } = jest.requireMock('@/app-layer/jobs/data-lifecycle') as { releaseAbandonedUploads: jest.Mock };
        releaseAbandonedUploads.mockClear();
        await reg.execute('data-lifecycle', { tenantId: 't1', dryRun: true });
        expect(releaseAbandonedUploads).not.toHaveBeenCalled();
        const result = await reg.execute('data-lifecycle', { tenantId: 't1' });
        expect(releaseAbandonedUploads).toHaveBeenCalledWith({ tenantId: 't1' });
        expect(result.details).toMatchObject({ abandonedUploads: { deleted: 0, held: 0, failed: 0 } });
    });

    // #5299 — a sweep that hit errors used to report success, so the job
    // history read green while a tenant still depended on the old key.
    it.each([
        ['key-rotation', '@/app-layer/jobs/key-rotation', 'runKeyRotation'],
        ['tenant-dek-rotation', '@/app-layer/jobs/tenant-dek-rotation', 'runTenantDekRotation'],
    ])('%s fails the job when the sweep reports errors', async (name, mod, fn) => {
        const runner = jest.requireMock(mod)[fn] as jest.Mock;
        const clean = await runner();
        runner.mockResolvedValueOnce({ ...clean, totalErrors: 3 });
        const result = await reg.execute(name, { tenantId: 't1', initiatedByUserId: 'u1' });
        expect(result.success).toBe(false);
        expect(result.errorMessage).toMatch(/3/);
    });

    it('data-lifecycle finishes the key rotations whose hold is over, and a dry run does not', async () => {
        const resume = jest.requireMock('@/app-layer/jobs/tenant-dek-rotation')
            .resumeHeldDekRotations as jest.Mock;
        resume.mockClear();
        resume.mockResolvedValueOnce({ due: 2, enqueued: 2 });
        const result = await reg.execute('data-lifecycle', { dryRun: false });
        expect(resume).toHaveBeenCalledWith({ tenantId: undefined });
        expect(result.details).toMatchObject({ heldKeyRotations: { due: 2, enqueued: 2 } });

        resume.mockClear();
        await reg.execute('data-lifecycle', { dryRun: true });
        expect(resume).not.toHaveBeenCalled();
    });

    // #5307 — a fan-out sweep that isolated failures used to report success,
    // even when EVERY item failed; snapshot and sla-monitor already did not.
    it.each([
        ['report-delivery', '@/app-layer/jobs/report-delivery-jobs', 'runReportDelivery', { failed: 2 }],
        ['external-write-dispatch', '@/app-layer/jobs/external-write-dispatch', 'runExternalWriteDispatchJob', { failedTenantPasses: 2 }],
    ])('%s fails the job — without a retry — when items failed', async (name, mod, fn, failure) => {
        const runner = jest.requireMock(mod)[fn] as jest.Mock;
        const clean = await runner();
        expect((await reg.execute(name, { tenantId: 't1' })).success).toBe(true);

        runner.mockResolvedValueOnce({ ...clean, ...failure });
        const result = await reg.execute(name, { tenantId: 't1' });
        expect(result.success).toBe(false);
        expect(result.errorMessage).toMatch(/2/);
        // The sweep already ran every item; the next tick is the retry.
        expect(result.noRetry).toBe(true);
    });
});

describe('executorRegistry.register — duplicate guard + reset', () => {
    it('throws on duplicate registration', () => {
        reg.register('unit-dupe-job', async () => ({
            jobName: 'unit-dupe-job',
            jobRunId: 'x',
            success: true,
            startedAt: new Date().toISOString(),
            completedAt: new Date().toISOString(),
            durationMs: 0,
            itemsScanned: 0,
            itemsActioned: 0,
            itemsSkipped: 0,
        }));
        expect(() =>
            reg.register('unit-dupe-job', async () => ({
                jobName: 'unit-dupe-job',
                jobRunId: 'y',
                success: true,
                startedAt: new Date().toISOString(),
                completedAt: new Date().toISOString(),
                durationMs: 0,
                itemsScanned: 0,
                itemsActioned: 0,
                itemsSkipped: 0,
            })),
        ).toThrow(/duplicate executor registration/i);
    });

    it('_reset() clears all registrations (test-only)', () => {
        expect(reg.size).toBeGreaterThan(0);
        reg._reset();
        expect(reg.size).toBe(0);
        expect(reg.listRegistered()).toEqual([]);
        expect(reg.has('health-check')).toBe(false);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE FIXTURE GUARDS ITSELF
//
// `jest.mock` factories above are hand-maintained SUBSETS of the modules they
// replace. When a module gains an export that an executor destructures, the
// factory silently yields `undefined`, the executor throws
// `… is not a function`, and the wrapper faithfully reports `success: false`.
//
// The failure is then reported AGAINST THE CODE UNDER TEST. That has now
// happened twice on the same module — `purgeIdentityArtefactsOlderThan`
// (#2843/#2897) and `purgeLegacyAccessSnapshotsOlderThan` (#3317) — and the
// note beside the first one says exactly why it is expensive: "a defect
// reported against the code under test rather than against the fixture that
// caused it".
//
// So: compare the factory's keys with the real module's FUNCTION exports and
// fail naming the missing key. The next person adding a purge gets a message
// about the fixture instead of a mystified `success: false`.
//
// Function exports only. Constants are not destructured by any executor, and a
// factory that had to track every constant would be a second inventory to keep
// in step for no benefit.
// ═══════════════════════════════════════════════════════════════════════════
describe('the data-lifecycle mock factory covers the module it replaces', () => {
    it('every function the real module exports is present in the mock', () => {
        const real = jest.requireActual('@/app-layer/jobs/data-lifecycle') as Record<
            string, unknown
        >;
        const mocked = require('@/app-layer/jobs/data-lifecycle') as Record<string, unknown>;

        const realFns = Object.keys(real).filter((k) => typeof real[k] === 'function');

        // The denominator beside the result. `requireActual` returning an empty
        // object — a path typo, a module that failed to load — would make the
        // comparison below pass over nothing, which is the exact shape of
        // check this whole block exists to stop.
        expect(realFns.length).toBeGreaterThanOrEqual(4);
        expect(realFns).toContain('runRetentionSweep');

        const missing = realFns.filter((k) => typeof mocked[k] !== 'function');
        expect(missing).toEqual([]);
    });
});
