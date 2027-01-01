/**
 * A MODULE'S JOB RUNS ONLY FOR A WORKSPACE THAT HOLDS THE MODULE NOW
 * (Inflect Business P02.3).
 *
 * The executor registry, through which every entrypoint (worker, scheduler,
 * cron, CLI) executes a job, asks the module grant reader before running any
 * job named for a module (`crm-…` / `erp-…`). A fixture executor is
 * registered under a module's name, so no real job runs; the reader is mocked
 * here and exercised against the real database in
 * `tests/integration/module-job-admission.test.ts`.
 */
jest.mock('@/lib/server/module-grants.server', () => ({
    readModuleJobAdmission: jest.fn(),
}));

import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import type { JobName, JobRunResult } from '@/app-layer/jobs/types';
import { MODULE_POLICY_REVISION, moduleOfJobName } from '@/lib/modules/gate';
import { readModuleJobAdmission } from '@/lib/server/module-grants.server';

const admission = readModuleJobAdmission as jest.MockedFunction<typeof readModuleJobAdmission>;

const RAN: JobRunResult = {
    jobName: 'fixture',
    jobRunId: 'fixture-run',
    success: true,
    startedAt: new Date(0).toISOString(),
    completedAt: new Date(0).toISOString(),
    durationMs: 1,
    itemsScanned: 3,
    itemsActioned: 1,
    itemsSkipped: 0,
};
const crmJob = jest.fn(async () => RAN);
const legacyJob = jest.fn(async () => RAN);
// Fixture names a module might use; the registry decides by name alone.
const CRM_JOB = 'crm-fixture-sweep' as JobName;
const LEGACY_JOB = 'fixture-legacy-sweep' as JobName;

beforeAll(() => {
    executorRegistry.register(CRM_JOB, crmJob as never);
    executorRegistry.register(LEGACY_JOB, legacyJob as never);
});

beforeEach(() => {
    admission.mockReset();
    crmJob.mockClear();
    legacyJob.mockClear();
});

describe('moduleOfJobName', () => {
    it('reads the module from the name, and only from a root and a hyphen', () => {
        expect(moduleOfJobName('crm-deal-reminders')).toBe('CRM');
        expect(moduleOfJobName('erp-vat-return-draft')).toBe('ERP');
        expect(moduleOfJobName('crmish-sweep')).toBeNull();
        expect(moduleOfJobName('erpdigest')).toBeNull();
        expect(moduleOfJobName('deadline-monitor')).toBeNull();
        expect(moduleOfJobName('task-due-notification')).toBeNull();
    });

    it('the module jobs registered are the ones the modules declare (the module registry test holds each to its manifest)', () => {
        const moduleJobs = executorRegistry
            .listRegistered()
            .filter((n) => n !== CRM_JOB && moduleOfJobName(n) !== null);
        // P04.1: CRM's first job, the consumer of its deal-stage events;
        // P08.2: its mailbox synchronisation and its reply outbox; P09.2a2:
        // campaign dispatch and the opt-out push to the marketing sink;
        // P09.3a: recording what the sink reported about its messages;
        // P11.3a: the sweep of its automation rules. ERP's first job answers a
        // CRM invoice request, and CRM's records that answer.
        // Islestone A2d: PM's purge and sort-key rebalance, enqueued per
        // workspace by Platform's nightly module-maintenance-dispatch; A6b
        // its cycle rollover, A7d its repeats, A8 its intake's wake and purge,
        // A12c its due reminders, A12e its daily digest, A24 its pages' purge and rebalance and A16 its
        // goals' purge, enqueued the same way, as is A20d's timesheet reminder. A9c's email fetch is enqueued by the inbound
        // webhook.
        // P27: ERP's watch on unconfirmed effects and its authority check.
        expect(moduleJobs).toEqual([
            'pm-work-item-purge',
            'pm-work-item-sortkey-rebalance',
            'pm-cycle-rollover',
            'pm-work-item-recurrence',
            'pm-intake-snooze-wake',
            'pm-intake-purge',
            'pm-work-item-due',
            'pm-notification-digest',
            'pm-notification-purge',
            'pm-intake-email-fetch',
            'pm-comment-email-fetch',
            'pm-comment-email-sweep',
            'pm-delegate-session-sweep',
            'pm-access-cleanup',
            'pm-comment-email-purge',
            'pm-chat-event',
            'pm-chat-teardown',
            'pm-chat-preview',
            'pm-chat-channel-post',
            'pm-knowledge-index',
            'pm-knowledge-upkeep',
            'pm-page-purge',
            'pm-page-version-compaction',
            'pm-search-index-rebuild',
            'pm-page-sortkey-rebalance',
            'pm-timesheet-reminder',
            'pm-goal-purge',
            'pm-calendar-sync-dispatch',
            'pm-calendar-sync-connection',
            'pm-calendar-teardown',
            'pm-file-check',
            'pm-file-thumbnail',
            'pm-file-recheck',
            'pm-checklist-record-pdf',
            'pm-checklist-record-send',
            'pm-status-report-draft',
            'pm-status-report-send',
            'pm-electrical-pack-pdf',
            'pm-file-sweep',
            'pm-attachment-purge',
            'pm-workspace-export',
            'pm-automation-event-dispatch',
            'pm-automation-rule-chain-dispatch',
            'pm-automation-execution-run',
            'pm-automation-sweep',
            'pm-automation-date-sweep',
            'pm-automation-purge',
            'pm-api-idempotency-purge',
            'pm-webhook-delivery',
            'pm-webhook-upkeep',
            'pm-webhook-purge',
            'pm-import-dry-run',
            'pm-import-write',
            'pm-import-undo',
            'pm-import-watchdog',
            'pm-import-staged-purge',
            'pm-import-source-expiry',
            'crm-deal-stage-changed',
            'crm-channel-sync',
            'crm-mail-reply-send',
            'crm-campaign-dispatch',
            'crm-marketing-optout-push',
            'crm-marketing-sink-events',
            'crm-automation-sweep',
            'erp-crm-request-answer',
            'crm-invoice-issued',
            'erp-unconfirmed-effect-watch',
            'erp-authority-check',
        ]);
    });
});

describe('the registry asks before running a module job', () => {
    it('runs it for a workspace that holds the module, and asks with the payload it was given', async () => {
        admission.mockResolvedValue({ admitted: true, heldModules: ['CRM'] });
        const result = await executorRegistry.execute(CRM_JOB, { tenantId: 't-held' } as never);
        expect(admission).toHaveBeenCalledWith('CRM', { tenantId: 't-held' });
        expect(crmJob).toHaveBeenCalledTimes(1);
        expect(result).toBe(RAN);
    });

    it('pauses it for a workspace that does not hold the module: nothing runs, nothing to retry', async () => {
        admission.mockResolvedValue({ admitted: false, reason: 'MODULE_NOT_HELD' });
        const result = await executorRegistry.execute(CRM_JOB, { tenantId: 't-opted-out' } as never);
        expect(crmJob).not.toHaveBeenCalled();
        expect(result).toMatchObject({
            jobName: CRM_JOB,
            success: true,
            itemsScanned: 0,
            itemsActioned: 0,
            pausedFor: { module: 'CRM', reason: 'MODULE_NOT_HELD' },
        });
        expect(result.noRetry).toBeUndefined();
    });

    it('pauses one that names no workspace', async () => {
        admission.mockResolvedValue({ admitted: false, reason: 'NO_TENANT' });
        const result = await executorRegistry.execute(CRM_JOB, {} as never);
        expect(crmJob).not.toHaveBeenCalled();
        expect(result.pausedFor).toEqual({ module: 'CRM', reason: 'NO_TENANT' });
    });

    it('a read that fails is a failed run, retried as any other, and never runs the job', async () => {
        admission.mockRejectedValue(new Error('database unavailable'));
        const result = await executorRegistry.execute(CRM_JOB, { tenantId: 't-held' } as never);
        expect(crmJob).not.toHaveBeenCalled();
        expect(result).toMatchObject({ success: false, errorMessage: 'database unavailable' });
        expect(result.pausedFor).toBeUndefined();
    });

    it('refuses work written under newer module rules than this worker enforces, and retries it (P02.3b)', async () => {
        admission.mockResolvedValue({ admitted: false, reason: 'NEWER_POLICY' });
        const result = await executorRegistry.execute(CRM_JOB, {
            tenantId: 't-held',
            policyRevision: MODULE_POLICY_REVISION + 1,
        } as never);
        expect(crmJob).not.toHaveBeenCalled();
        // Not a pause: a newer worker in the same rolling deploy runs it.
        expect(result.success).toBe(false);
        expect(result.errorMessage).toMatch(/^MODULE_POLICY_NEWER/);
        expect(result.pausedFor).toBeUndefined();
        expect(result.noRetry).toBeUndefined();
    });

    it('never asks about a job that is not a module’s', async () => {
        const result = await executorRegistry.execute(LEGACY_JOB, { tenantId: 't-any' } as never);
        expect(admission).not.toHaveBeenCalled();
        expect(legacyJob).toHaveBeenCalledTimes(1);
        expect(result).toBe(RAN);
    });
});
