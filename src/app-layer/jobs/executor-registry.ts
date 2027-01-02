/**
 * Job Executor Registry — Typed Job Dispatch
 *
 * Provides a central, type-safe registry that maps job names to their
 * executor functions. This decouples job *dispatch* from job *scheduling*,
 * allowing any entrypoint (BullMQ worker, Vercel Cron route, node-cron,
 * CLI scripts) to execute jobs through one unified interface.
 *
 * Architecture:
 *   ┌─────────────┐     ┌──────────────────┐     ┌──────────────┐
 *   │ BullMQ      │────▶│                  │────▶│ automation   │
 *   │ Worker      │     │  ExecutorRegistry │     │ runner       │
 *   ├─────────────┤     │                  │     ├──────────────┤
 *   │ Vercel Cron │────▶│  .execute(name,  │────▶│ evidence     │
 *   │ Route       │     │    payload)       │     │ expiry       │
 *   ├─────────────┤     │                  │     ├──────────────┤
 *   │ node-cron   │────▶│  .getExecutor()  │────▶│ retention    │
 *   │ Scheduler   │     │  .listRegistered()│    │ sweep        │
 *   └─────────────┘     └──────────────────┘     └──────────────┘
 *
 * Usage:
 *   import { executorRegistry } from '@/app-layer/jobs/executor-registry';
 *   const result = await executorRegistry.execute('vendor-renewal-check', {});
 *
 * Adding new jobs:
 *   1. Define payload in types.ts (JobPayloadMap)
 *   2. Create job module (e.g. vendor-renewal-check.ts)
 *   3. Register executor below
 *
 * @module app-layer/jobs/executor-registry
 */
import { logger } from '@/lib/observability/logger';
import { redactDirectoryIdentifiers } from '@/lib/security/redact-directory-identifiers';
import { recordJobMetrics } from '@/lib/observability/metrics';
import { env } from '@/env';
import {
    shouldBypassQueueRetry,
    IntegrationRateLimitedError,
} from '@/app-layer/integrations/http-resilience';
import { recordQueueRetryBypass } from '@/lib/observability/integration-metrics';
import type { ArchiveImportRun } from '../services/archive-import';
import type { JobName, JobPayload, JobRunResult, NamesEveryField } from './types';
import { MODULE_POLICY_REVISION, moduleOfJobName } from '@/lib/modules/gate';
import { readModuleJobAdmission } from '@/lib/server/module-grants.server';

// ─── Executor Contract ──────────────────────────────────────────────

/**
 * Optional context the worker passes to executors that benefit from
 * mid-run observability hooks. Today only `updateProgress` is wired —
 * forwarded by the BullMQ worker as `(p) => job.updateProgress(p)`.
 * The Vercel Cron / node-cron / CLI entrypoints don't supply this
 * (they run outside a BullMQ Job), so executors must treat the
 * callbacks as optional and degrade gracefully when absent.
 *
 * Payload shape is intentionally `unknown` — each executor designs
 * its own progress JSON. The shape MUST NOT carry secrets, raw
 * keys, or anything sensitive: it's surfaced via the public job-
 * status endpoints.
 */
export interface JobExecutorContext {
    /**
     * Report mid-run progress. Called per meaningful boundary
     * (typically per batch / per phase). The callback awaits the
     * underlying transport (BullMQ -> Redis); executors should
     * `await` it so the GET status endpoint sees the latest value
     * immediately.
     */
    updateProgress?: (progress: unknown) => Promise<void>;
    /** No worker had this job before: not a retry, not a job put back, not one a killed worker left. */
    neverRanBefore?: boolean;
}

/**
 * A job executor function.
 *
 * Takes a typed payload and returns a `JobRunResult`.
 * Executors are responsible for:
 *   - Performing the job's business logic
 *   - Using `runJob()` for observability
 *   - Returning a consistent `JobRunResult`
 *   - NOT catching errors (let the registry handle fault isolation)
 *
 * The optional `ctx` argument carries worker-injected hooks (e.g.
 * BullMQ progress reporting). Executors that don't need it can
 * ignore it; entrypoints that don't supply it (cron, CLI) pass
 * nothing.
 */
export type JobExecutor<T extends JobName> = (
    payload: JobPayload<T>,
    ctx?: JobExecutorContext,
) => Promise<JobRunResult>;

// ─── Registry Implementation ────────────────────────────────────────

/**
 * Internal storage for registered executors.
 * Uses `Map` for O(1) lookup and safe iteration.
 */
/**
 * Storage type for the heterogeneous registry. A `Map` value cannot
 * preserve the per-job `JobExecutor<T>` relationship: function params
 * are contravariant, so a concrete `JobExecutor<'somejob'>` is NOT
 * assignable to `JobExecutor<JobName>` (it can't accept the full
 * payload union). We erase the payload to `never` on store — every
 * concrete `JobExecutor<T>` IS assignable to `JobExecutor<never>`
 * (a bottom param accepts any specific argument) — and re-narrow with
 * a cast on retrieval in `execute`, where the `name: T` argument makes
 * the `JobExecutor<T>` target sound.
 */
type StoredExecutor = JobExecutor<never>;
const executors = new Map<string, StoredExecutor>();

/**
 * The executor registry — singleton service.
 *
 * Thread-safe in Node.js (single-threaded). Registry mutations
 * (register) should only happen at module load time.
 */
export const executorRegistry = {
    /**
     * Register a job executor.
     *
     * @param name — job name (must match a key in JobPayloadMap)
     * @param executor — async function that processes the job
     * @throws if a duplicate registration is attempted
     */
    register<T extends JobName>(name: T, executor: JobExecutor<T>): void {
        if (executors.has(name)) {
            throw new Error(
                `Duplicate executor registration for job "${name}". ` +
                `Each job must have exactly one executor.`,
            );
        }
        executors.set(name, executor);
        logger.debug('executor registered', {
            component: 'executor-registry',
            jobName: name,
        });
    },

    /**
     * Execute a job by name with fault isolation.
     *
     * If the executor throws, the error is caught, logged, and
     * a failure `JobRunResult` is returned. One failing job
     * never crashes the scheduler or other jobs.
     *
     * @param name — job name
     * @param payload — typed payload
     * @param ctx — optional hooks (e.g. BullMQ progress callback)
     *   forwarded by the worker. Cron / CLI entrypoints leave this
     *   unset; executors that need progress must guard the calls.
     * @returns JobRunResult (always — never throws)
     */
    async execute<T extends JobName>(
        name: T,
        payload: JobPayload<T>,
        ctx?: JobExecutorContext,
    ): Promise<JobRunResult> {
        // Re-narrow the payload-erased StoredExecutor back to this job's
        // concrete executor — sound because `name: T` keys the lookup.
        const executor = executors.get(name) as JobExecutor<T> | undefined;
        const startedAt = new Date().toISOString();
        const startMs = performance.now();
        const jobRunId = crypto.randomUUID();

        if (!executor) {
            logger.error('no executor registered for job', {
                component: 'executor-registry',
                jobName: name,
            });
            return {
                jobName: name,
                jobRunId,
                success: false,
                startedAt,
                completedAt: new Date().toISOString(),
                durationMs: 0,
                itemsScanned: 0,
                itemsActioned: 0,
                itemsSkipped: 0,
                errorMessage: `No executor registered for job "${name}"`,
            };
        }

        try {
            // A module's job runs only for a workspace that holds the module NOW
            // (Inflect Business P02.3). Asked here, the one place every entrypoint
            // executes through, so no module job can forget it; asked when the
            // job runs, so a grant withdrawn or a workspace opted out while it
            // waited in the queue stops it. A refusal does nothing and is not
            // retried; a failed read is a failed run, retried as any other. Every
            // other job is untouched and pays no read.
            const owner = moduleOfJobName(name);
            if (owner) {
                const admission = await readModuleJobAdmission(owner, payload);
                // Every decision is recorded with the rules it was made under
                // (P02.3b), so a stale worker's decisions can be told apart.
                const verdict = admission.admitted
                    ? 'module job admitted'
                    : admission.reason === 'NEWER_POLICY'
                      ? 'module job deferred to a newer worker'
                      : 'module job paused';
                logger.info(verdict, {
                    component: 'executor-registry',
                    jobName: name,
                    jobRunId,
                    module: owner,
                    policyRevision: MODULE_POLICY_REVISION,
                    ...(admission.admitted ? {} : { reason: admission.reason }),
                });
                if (!admission.admitted) {
                    const reason = admission.reason;
                    if (reason === 'NEWER_POLICY') {
                        // Written under rules this build does not know (P02.3b):
                        // not a pause, a failure the queue retries, so a worker
                        // of the newer build runs it once the deploy has
                        // replaced this one.
                        recordJobMetrics({ jobName: name, success: false, durationMs: 0 });
                        return {
                            jobName: name,
                            jobRunId,
                            success: false,
                            startedAt,
                            completedAt: new Date().toISOString(),
                            durationMs: 0,
                            itemsScanned: 0,
                            itemsActioned: 0,
                            itemsSkipped: 0,
                            errorMessage: 'MODULE_POLICY_NEWER: the job was written under newer module rules than this worker enforces',
                        };
                    }
                    recordJobMetrics({ jobName: name, success: true, durationMs: 0 });
                    return {
                        jobName: name,
                        jobRunId,
                        success: true,
                        startedAt,
                        completedAt: new Date().toISOString(),
                        durationMs: 0,
                        itemsScanned: 0,
                        itemsActioned: 0,
                        itemsSkipped: 0,
                        pausedFor: { module: owner, reason },
                    };
                }
            }

            const result = await executor(payload, ctx);
            // ── Record job success metric ──
            recordJobMetrics({
                jobName: name,
                success: result.success,
                durationMs: result.durationMs ?? Math.round(performance.now() - startMs),
            });
            return result;
        } catch (error) {
            const durationMs = Math.round(performance.now() - startMs);
            const errorMessage = error instanceof Error
                ? error.message
                : String(error);

            logger.error('job executor threw', {
                component: 'executor-registry',
                jobName: name,
                jobRunId,
                durationMs,
                error: errorMessage,
            });

            // ── Record job failure metric ──
            recordJobMetrics({ jobName: name, success: false, durationMs });

            const bypass = shouldBypassQueueRetry(error);
            if (bypass) {
                // Counted separately from the failure itself: "a sync failed"
                // and "a sync failed AND we declined to retry it" are different
                // operational facts, and a classifier bug shows up here as a
                // suppression rate that does not match the failure mix.
                recordQueueRetryBypass({
                    jobName: name,
                    reason:
                        error instanceof IntegrationRateLimitedError
                            ? 'rate_limited'
                            : 'terminal',
                });
            }

            // Every executor throw funnels through here, so this is the one
            // place that has to decide whether BullMQ should immediately re-run
            // the job. A revoked credential or a long throttle must not be
            // answered with three more attempts in 35 seconds — see
            // `shouldBypassQueueRetry`. The job still FAILS; only the immediate
            // retry is suppressed.
            return {
                jobName: name,
                jobRunId,
                success: false,
                startedAt,
                completedAt: new Date().toISOString(),
                durationMs,
                itemsScanned: 0,
                itemsActioned: 0,
                itemsSkipped: 0,
                errorMessage,
                ...(bypass ? { noRetry: true } : {}),
            };
        }
    },

    /**
     * Get the executor for a job name (or undefined).
     * Useful for the BullMQ worker to check registration before dispatch.
     */
    getExecutor<T extends JobName>(name: T): JobExecutor<T> | undefined {
        return executors.get(name) as JobExecutor<T> | undefined;
    },

    /**
     * Check if an executor is registered for a job name.
     */
    has(name: string): boolean {
        return executors.has(name);
    },

    /**
     * List all registered job names.
     */
    listRegistered(): string[] {
        return Array.from(executors.keys());
    },

    /**
     * Total number of registered executors.
     */
    get size(): number {
        return executors.size;
    },

    /**
     * Clear all registrations. **Test-only.**
     * @internal
     */
    _reset(): void {
        executors.clear();
    },
};

// ─── Default Registrations ──────────────────────────────────────────
//
// Each registration uses dynamic import so that heavy modules
// (Prisma, integration SDK, etc.) are only loaded when the job
// actually executes — not at registry import time.
// ─────────────────────────────────────────────────────────────────────

/**
 * Helper: create a normalized JobRunResult from a legacy job's
 * ad-hoc return shape. Jobs that already return JobRunResult
 * should be registered directly.
 */
function makeResult(
    jobName: string,
    startedAt: string,
    startMs: number,
    scanned: number,
    actioned: number,
    skipped: number,
    details?: Record<string, unknown>,
    outcome?: JobOutcome,
): JobRunResult {
    return {
        jobName,
        jobRunId: crypto.randomUUID(),
        success: outcome ? outcome.status !== 'ERROR' : true,
        startedAt,
        completedAt: new Date().toISOString(),
        durationMs: Math.round(performance.now() - startMs),
        itemsScanned: scanned,
        itemsActioned: actioned,
        itemsSkipped: skipped,
        details,
        ...(outcome?.errorMessage && outcome.status === 'ERROR'
            ? { errorMessage: outcome.errorMessage }
            : {}),
        ...(outcome?.noRetry ? { noRetry: true } : {}),
    };
}

/**
 * The outcome an integration usecase reports back, for jobs that CATCH their
 * own failures instead of throwing.
 *
 * Those usecases return `status: 'ERROR'` in a result object, so before this
 * existed `makeResult` hardcoded `success: true` and a sync that failed
 * completely — revoked credential, dead network — was recorded by the queue as
 * a success. Job metrics, alerting and the BullMQ failed set all read clean.
 *
 * ## `status !== 'ERROR'`, never `status === 'PASSED'`
 *
 * The posture usecases report four statuses, and `FAILED` means *the compliance
 * check found a real gap* — a perfectly successful collection. Treating that as
 * a job failure would turn every tenant's genuine findings into retried job
 * failures, which is a worse bug than the one being fixed. Only `ERROR` means
 * the job itself broke.
 *
 * `PARTIAL` (H3-2) is likewise a success: a directory over MAX_USERS is synced
 * across several runs, and each run that stores a cursor and stops has done
 * exactly what it should. Reporting it as a failure would page someone nightly
 * for a large directory working as designed.
 */
interface JobOutcome {
    status: 'PASSED' | 'FAILED' | 'ERROR' | 'NOT_APPLICABLE' | 'SKIPPED' | 'PARTIAL';
    errorMessage?: string;
    noRetry?: boolean;
}

/**
 * The outcome of a fan-out sweep that isolates per-item failures (#5307).
 *
 * Isolation keeps one tenant's fault from stopping the others, but the run is
 * still not a clean one: any isolated failure makes it an ERROR, the shape
 * `snapshot` and `sla-monitor` already use (`success: errored === 0`).
 * `noRetry`, because the sweep already ran every item once and a BullMQ retry
 * would re-run the whole fan-out for the ones that succeeded; the next
 * scheduled tick is the retry.
 */
export function fanOutOutcome(
    jobName: string,
    failures: number,
    what: string,
): JobOutcome | undefined {
    if (failures === 0) return undefined;
    return {
        status: 'ERROR',
        errorMessage: `${jobName}: ${failures} ${what}`,
        noRetry: true,
    };
}

/** The outcome of a master-KEK rotation sweep (#5299). */
export function keyRotationOutcome(
    totalErrors: number,
    dekRewrapped: boolean,
    dekRewrapError: string | undefined,
): JobOutcome {
    if (totalErrors === 0 && dekRewrapped) return { status: 'PASSED' };
    const parts: string[] = [];
    if (!dekRewrapped) parts.push(`DEK not re-wrapped${dekRewrapError ? ` (${dekRewrapError})` : ''}`);
    if (totalErrors > 0) parts.push(`${totalErrors} error(s)`);
    return { status: 'ERROR', errorMessage: `key-rotation: ${parts.join('; ')}` };
}

// ── health-check ─────────────────────────────────────────────────────

executorRegistry.register('health-check', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    return makeResult('health-check', startedAt, startMs, 0, 0, 0, {
        enqueuedAt: payload.enqueuedAt,
        message: payload.message ?? 'pong',
        processedAt: new Date().toISOString(),
    });
});

// ── nvd-cve-sync ─────────────────────────────────────────────────────

executorRegistry.register('nvd-cve-sync', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runNvdCveSync } = await import('./nvd-cve-sync');
    const r = await runNvdCveSync(payload);
    return makeResult('nvd-cve-sync', startedAt, startMs, r.fetched, r.upserted, 0, {
        skipped: r.skipped,
        fetched: r.fetched,
        upserted: r.upserted,
        matched: r.matched,
        windowStart: r.windowStart,
        windowEnd: r.windowEnd,
    });
});

// ── automation-runner ────────────────────────────────────────────────

executorRegistry.register('automation-runner', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runScheduledAutomations } = await import('./automation-runner');
    const r = await runScheduledAutomations({
        tenantId: payload.tenantId,
        dryRun: payload.dryRun,
        delivery: payload.delivery,
    });
    return makeResult(
        'automation-runner', startedAt, startMs,
        r.totalDue, r.executed, r.skipped,
        { passed: r.passed, failed: r.failed, errors: r.errors, dryRun: r.dryRun },
    );
});

// ── daily-evidence-expiry ────────────────────────────────────────────

executorRegistry.register('daily-evidence-expiry', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runDailyEvidenceExpiryNotifications } = await import('./dailyEvidenceExpiry');
    const r = await runDailyEvidenceExpiryNotifications({
        tenantId: payload.tenantId,
        skipOutbox: payload.skipOutbox,
    });
    const totalCreated = r.sweeps.days30.tasksCreated
        + r.sweeps.days7.tasksCreated + r.sweeps.days1.tasksCreated;
    const totalSkipped = r.sweeps.days30.skippedDuplicate
        + r.sweeps.days7.skippedDuplicate + r.sweeps.days1.skippedDuplicate;
    const totalScanned = r.sweeps.days30.scanned
        + r.sweeps.days7.scanned + r.sweeps.days1.scanned;
    return makeResult(
        'daily-evidence-expiry', startedAt, startMs,
        totalScanned, totalCreated, totalSkipped,
        { sweeps: r.sweeps, outbox: r.outbox },
    );
});

// ── data-lifecycle ───────────────────────────────────────────────────

executorRegistry.register('data-lifecycle', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const {
        purgeSoftDeletedOlderThan,
        purgeExpiredEvidenceOlderThan,
        purgeIdentityArtefactsOlderThan,
        purgeIntegrationWebhookEventsOlderThan,
        purgeLegacyAccessSnapshotsOlderThan,
        purgeRetiredAgentMemories,
        purgeExpiredAssistantChats,
        finishFileReleases,
        releaseAbandonedUploads,
        purgeTrustCenterAgentVisitsOlderThan,
        purgeClientFilesPastPeriod,
        runRetentionSweep,
    } = await import('./data-lifecycle');

    const purgeResults = await purgeSoftDeletedOlderThan({
        tenantId: payload.tenantId,
        dryRun: payload.dryRun,
    });
    const evidencePurge = await purgeExpiredEvidenceOlderThan({
        tenantId: payload.tenantId,
        dryRun: payload.dryRun,
    });
    // The two JML artefacts, pruned by AGE rather than by a per-row
    // `retentionUntil` — see the function's docblock for why they are not in
    // RETENTION_MODELS.
    const identityPurge = await purgeIdentityArtefactsOlderThan({
        tenantId: payload.tenantId,
        dryRun: payload.dryRun,
    });
    // Inbound integration deliveries, by age: verified ones on the operational
    // clock, unverified ones on a shorter one.
    const webhookEventPurge = await purgeIntegrationWebhookEventsOlderThan({
        tenantId: payload.tenantId,
        dryRun: payload.dryRun,
    });
    // #3317 — legacy access snapshots and the identified people inside them.
    // Also pruned by AGE rather than a per-row `retentionUntil`, and for a
    // sharper reason than the JML artefacts above: the clock is the run that
    // CONSUMED the snapshot, which lives on a child table, so there is no
    // column on the row that could carry it.
    //
    // BEFORE `purgeSoftDeletedTenants` below, with the rest, and after the
    // per-row sweeps for the same reason they are ordered that way.
    const legacySnapshotPurge = await purgeLegacyAccessSnapshotsOlderThan({
        tenantId: payload.tenantId,
        dryRun: payload.dryRun,
    });

    // Agent memory, Step 8 (D-MEM-10): memories past their retention, and
    // replaced ones past the tenant's keep period. Before the tenant purge,
    // which cascades whatever is left of a purged tenant's memories.
    const agentMemoryPurge = await purgeRetiredAgentMemories({
        tenantId: payload.tenantId,
        dryRun: payload.dryRun,
    });

    // Saved chats with the assistant past the workspace's period.
    const assistantChatPurge = await purgeExpiredAssistantChats({ tenantId: payload.tenantId, dryRun: payload.dryRun });

    // Signed-agent visit counts past their year (web-bot-auth 3.3).
    const agentVisitPurge = await purgeTrustCenterAgentVisitsOlderThan({
        tenantId: payload.tenantId,
        dryRun: payload.dryRun,
    });

    // An audit client's files past the period its firm set. After the evidence
    // purge above, which frees the uploads whose Evidence row it removed.
    const clientFilePurge = await purgeClientFilesPastPeriod({
        tenantId: payload.tenantId,
        dryRun: payload.dryRun,
    });

    const retentionResults = await runRetentionSweep({
        tenantId: payload.tenantId,
        dryRun: payload.dryRun,
    });

    // Files of uploads that never finished, claimed and released.
    const abandonedUploads = payload.dryRun ? null : await releaseAbandonedUploads({ tenantId: payload.tenantId });

    // One-person exports (F4): a released one whose link lapsed, and a prepared
    // one nobody released within seven days, end and their files go. Before the
    // file releases below, which finish what a failed delete left.
    const personExports = payload.dryRun
        ? null
        : await (await import('../usecases/person-export/person-exports')).expirePersonExports();

    // Stored files claimed for deletion whose bytes are still there. Before
    // the tenant purge, which takes the rows that name them.
    const fileReleases = payload.dryRun ? null : await finishFileReleases({ tenantId: payload.tenantId });

    // Uploads in pieces: idle ones ended, what ended ones left at the store
    // removed, sealed ones whose job never ran asked for again. Before the
    // tenant purge, which takes the rows that name them.
    const storedUploads = payload.dryRun
        ? null
        : await (await import('../services/stored-upload-sweep')).sweepStoredUploads({ tenantId: payload.tenantId });

    // ZIP imports the same way: ones whose job was lost asked for again, ones
    // that could not be finished ended, and old rows dropped.
    const archiveImports = payload.dryRun
        ? null
        : await (await import('../services/archive-import-sweep')).sweepArchiveImports({ tenantId: payload.tenantId });

    // Step 5c (#4166) — what Inflect created in customers' Anthropic
    // workspaces. The OPEN clean-ups (a removed connection, a DSAR erasure)
    // are retried with the disabled connection's key until done, or ABANDONED
    // after 30 days; then the reconciliation retries the sessions whose
    // delete failed (#5843), settles the sessions a dead worker abandoned
    // (Step 5H, #4169) and reads back the sessions recorded DELETED.
    // Both BEFORE the tenant purge, which closes
    // the open records of the tenants it purges. A dry run sends nothing.
    const managedAgentsCleanup = payload.dryRun
        ? null
        : await (async () => {
            const { retryOpenManagedAgentsCleanups, reconcileLostSessionDeletes } = await import(
                '../usecases/managed-agents-cleanup'
            );
            return {
                retried: await retryOpenManagedAgentsCleanups(),
                reconciled: await reconcileLostSessionDeletes(),
            };
        })();

    // Webhook rules stored before their address and headers were encrypted.
    // Idempotent: once every rule is sealed it finds none.
    const { sealWebhookRules } = await import('../automation/webhook-backfill');
    const webhookRulesSealed = await sealWebhookRules({
        tenantId: payload.tenantId,
        dryRun: payload.dryRun,
    });

    // Agent code execution, Step 2 — a run's code sandbox whose run is no
    // longer running, found by its lease and deleted as the run's session
    // would have. Bounded, metered, never a collector's sandbox; a dry run
    // sends nothing. Before the tenant purge, which cascades the leases.
    const codeSandboxes = payload.dryRun
        ? null
        : await (async () => {
            const { reconcileCodeSandboxes, codeSandboxReconcileTransportFromEnv } = await import(
                '../usecases/code-sandbox-reconcile'
            );
            return reconcileCodeSandboxes({ transport: codeSandboxReconcileTransportFromEnv });
        })();

    // Agent 365 Step 5a — Work IQ delegated tokens past their expiry, staged
    // or claimed. Each is useless once expired; it is removed rather than
    // kept, because the owner's rule is that nothing of a member's Microsoft
    // sign-in outlives the run (or the hour) it was for. Every read of the
    // table also drops the member's own expired token as it goes.
    const workIqTokensExpired = payload.dryRun
        ? null
        : await (await import('../usecases/agent-365-work-iq')).deleteExpiredWorkIqTokens();

    // Agent 365 Step 5b2 — Work IQ tool lists a reviewer read, past their 15
    // minutes. Working state for a review in progress, never kept beyond it.
    const workIqToolListsExpired = payload.dryRun
        ? null
        : await (await import('../usecases/agent-365-work-iq-tool-review')).deleteExpiredWorkIqToolLists();

    // Workspace key rotations whose previous key may now be retired: the sweep
    // is enqueued again, checks every value and drops the key. A dry run
    // enqueues nothing.
    const heldKeyRotations = payload.dryRun
        ? null
        : await (await import('./tenant-dek-rotation')).resumeHeldDekRotations({
            tenantId: payload.tenantId,
        });

    // #2747 — tenants deleted from the org plane. Runs LAST, after the
    // per-model purges above: those work on `deletedAt` per row and would
    // otherwise be scanning tables this is about to empty wholesale.
    //
    // Deliberately NOT scoped by `payload.tenantId`. That field narrows the
    // sweeps above to one tenant's rows; here it would mean "purge this
    // tenant", which is a destructive operator action and not something a
    // routine daily job should infer from a payload field that means something
    // else everywhere near it. `purgeSoftDeletedTenants({ tenantId })` is
    // available directly for that.
    const { purgeSoftDeletedTenants } = await import(
        '../usecases/tenant-purge'
    );
    const tenantPurge = await purgeSoftDeletedTenants({ dryRun: payload.dryRun });

    const totalScanned = purgeResults.reduce((s, r) => s + r.scanned, 0)
        + evidencePurge.scanned
        + identityPurge.reduce((s, r) => s + r.scanned, 0)
        + webhookEventPurge.reduce((s, r) => s + r.scanned, 0)
        + legacySnapshotPurge.reduce((s, r) => s + r.scanned, 0)
        + agentMemoryPurge.reduce((s, r) => s + r.scanned, 0)
        + assistantChatPurge.scanned
        + agentVisitPurge.scanned
        + clientFilePurge.reduce((s, r) => s + r.scanned, 0)
        + retentionResults.reduce((s, r) => s + r.scanned, 0)
        + tenantPurge.length;
    const totalActioned = purgeResults.reduce((s, r) => s + r.purged, 0)
        + evidencePurge.purged
        + identityPurge.reduce((s, r) => s + r.purged, 0)
        + webhookEventPurge.reduce((s, r) => s + r.purged, 0)
        + legacySnapshotPurge.reduce((s, r) => s + r.purged, 0)
        + agentMemoryPurge.reduce((s, r) => s + r.purged, 0)
        + assistantChatPurge.purged
        + agentVisitPurge.purged
        + clientFilePurge.reduce((s, r) => s + r.purged, 0)
        + retentionResults.reduce((s, r) => s + r.expired, 0)
        + tenantPurge.reduce((s, r) => s + r.totalRows, 0);
    const rowsFailed = [...purgeResults, ...clientFilePurge].reduce((s, r) => s + r.failed, evidencePurge.failed);

    return makeResult(
        'data-lifecycle', startedAt, startMs,
        totalScanned, totalActioned, 0,
        {
            webhookEventPurge,
            purgeResults, evidencePurge, identityPurge, legacySnapshotPurge, agentMemoryPurge,
            webhookRulesSealed,
            assistantChatPurge, agentVisitPurge, clientFilePurge, retentionResults, tenantPurge, managedAgentsCleanup, codeSandboxes, workIqTokensExpired, workIqToolListsExpired,
            fileReleases,
            abandonedUploads,
            personExports,
            storedUploads,
            archiveImports,
            heldKeyRotations,
        },
        // Reported last: a row that failed held back no other row and no later step.
        fanOutOutcome('data-lifecycle', rowsFailed, 'record(s) could not be purged'),
    );
});

// ── policy-review-reminder ───────────────────────────────────────────

executorRegistry.register('policy-review-reminder', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { processOverdueReminders } = await import('./policyReviewReminder');
    const { prisma } = await import('@/lib/prisma');
    const r = await processOverdueReminders(prisma, { tenantId: payload.tenantId });
    return makeResult(
        'policy-review-reminder', startedAt, startMs,
        r.processed, r.processed, 0,
        { policies: r.policies },
    );
});

// ── access-review-reminder (Epic G-4) ───────────────────────────────

executorRegistry.register('access-review-reminder', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { processAccessReviewReminders } = await import(
        './access-review-reminder'
    );
    const { prisma } = await import('@/lib/prisma');
    const r = await processAccessReviewReminders(prisma, {
        tenantId: payload.tenantId,
    });
    return makeResult(
        'access-review-reminder',
        startedAt,
        startMs,
        r.scanned,
        r.enqueued,
        0,
        {
            skippedDuplicate: r.skippedDuplicate,
            skippedNoEmail: r.skippedNoEmail,
            skippedReviewerNotMember: r.skippedReviewerNotMember,
            skippedComplete: r.skippedComplete,
        },
    );
});

// ── access-review-overdue-escalation (Audit Coherence S7) ───────────

executorRegistry.register('access-review-overdue-escalation', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { processAccessReviewOverdueEscalation } = await import(
        './access-review-overdue-escalation'
    );
    const { prisma } = await import('@/lib/prisma');
    const r = await processAccessReviewOverdueEscalation(prisma, {
        tenantId: payload.tenantId,
    });
    return makeResult(
        'access-review-overdue-escalation',
        startedAt,
        startMs,
        r.scanned,
        r.enqueued,
        0,
        {
            skippedDuplicate: r.skippedDuplicate,
            skippedNoAdminEmail: r.skippedNoAdminEmail,
            skippedComplete: r.skippedComplete,
        },
    );
});

// ── exception-expiry-monitor (Epic G-5) ─────────────────────────────

executorRegistry.register('exception-expiry-monitor', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runExceptionExpiryMonitor } = await import(
        './exception-expiry-monitor'
    );
    const { prisma } = await import('@/lib/prisma');
    const r = await runExceptionExpiryMonitor(prisma, {
        tenantId: payload.tenantId,
    });
    return makeResult(
        'exception-expiry-monitor',
        startedAt,
        startMs,
        r.scanned,
        r.enqueued,
        0,
        {
            skippedDuplicate: r.skippedDuplicate,
            skippedNoEmail: r.skippedNoEmail,
            skippedNoRecipient: r.skippedNoRecipient,
        },
    );
});

// ── task-due-notification ───────────────────────────────────────────

executorRegistry.register('task-due-notification', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { processTaskDueNotifications } = await import(
        './task-due-notification'
    );
    const { prisma } = await import('@/lib/prisma');
    const r = await processTaskDueNotifications(prisma, {
        tenantId: payload.tenantId,
        tz: env.NOTIFICATIONS_TZ,
    });
    return makeResult(
        'task-due-notification',
        startedAt,
        startMs,
        r.scanned,
        r.created,
        r.skippedDuplicate,
        { byWindow: r.byWindow },
    );
});

// ── company-papers-sweep (Inflect Business P38) ──────────────────────

executorRegistry.register('company-papers-sweep', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runCompanyPapersSweep } = await import('./company-papers-sweep');
    const { prisma } = await import('@/lib/prisma');
    const r = await runCompanyPapersSweep(prisma, { tenantId: payload.tenantId, tz: env.NOTIFICATIONS_TZ });
    return makeResult('company-papers-sweep', startedAt, startMs, r.scanned, r.handedOver + r.notified, 0, {
        handedOver: r.handedOver,
        overdue: r.overdue,
        notified: r.notified,
    });
});

// ── evidence-request-due-notification (#6040) ────────────────────────

executorRegistry.register('evidence-request-due-notification', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { processEvidenceRequestDueNotifications } = await import(
        './evidence-request-due-notification'
    );
    const { prisma } = await import('@/lib/prisma');
    const r = await processEvidenceRequestDueNotifications(prisma, {
        tenantId: payload.tenantId,
        tz: env.NOTIFICATIONS_TZ,
    });
    return makeResult(
        'evidence-request-due-notification',
        startedAt,
        startMs,
        r.scanned,
        r.created,
        r.skippedDuplicate,
        { byWindow: r.byWindow, emailed: r.emailed },
    );
});

// ── evidence-request-release (Infleqt Audit 4Uj, #6453) ──────────────

executorRegistry.register('evidence-request-release', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { processEvidenceRequestReleases } = await import('./evidence-request-release');
    const { prisma } = await import('@/lib/prisma');
    const r = await processEvidenceRequestReleases(prisma, {
        tenantId: payload.tenantId,
        tz: env.NOTIFICATIONS_TZ,
    });
    return makeResult(
        'evidence-request-release',
        startedAt,
        startMs,
        r.scanned,
        r.released,
        r.left,
        { failed: r.failed, byFailure: r.byFailure },
    );
});

// ── client-request-digest (Infleqt Audit 3e part 2, #6240) ───────────

executorRegistry.register('client-request-digest', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { processClientRequestDigest } = await import('./client-request-digest');
    const { prisma } = await import('@/lib/prisma');
    const r = await processClientRequestDigest(prisma, {
        tenantId: payload.tenantId,
        tz: env.NOTIFICATIONS_TZ,
    });
    return makeResult(
        'client-request-digest',
        startedAt,
        startMs,
        r.readers,
        r.sent,
        r.skippedNothingWaiting + r.skippedDuplicate,
        { skippedNothingWaiting: r.skippedNothingWaiting, skippedDuplicate: r.skippedDuplicate },
    );
});

// ── retention-sweep ──────────────────────────────────────────────────

executorRegistry.register('retention-sweep', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runEvidenceRetentionSweep } = await import('./retention');
    const r = await runEvidenceRetentionSweep({
        tenantId: payload.tenantId,
        dryRun: payload.dryRun,
    });
    return makeResult(
        'retention-sweep', startedAt, startMs,
        r.scanned, r.archived, 0,
        { expired: r.expired, dryRun: r.dryRun },
    );
});

// ── vendor-renewal-check ─────────────────────────────────────────────

executorRegistry.register('vendor-renewal-check', async (payload) => {
    const { runVendorRenewalCheck } = await import('./vendor-renewal-check');
    const { result } = await runVendorRenewalCheck({ tenantId: payload.tenantId });
    return result;
});

// ── vendor-monitoring ────────────────────────────────────────────────

executorRegistry.register('vendor-monitoring', async (payload) => {
    const { runVendorMonitoringJob } = await import('./vendor-monitoring');
    const { result } = await runVendorMonitoringJob({ tenantId: payload.tenantId, vendorId: payload.vendorId });
    return result;
});

// ── deadline-monitor ─────────────────────────────────────────────────

executorRegistry.register('deadline-monitor', async (payload) => {
    const { runDeadlineMonitor } = await import('./deadline-monitor');
    const { result } = await runDeadlineMonitor({
        tenantId: payload.tenantId,
        windows: payload.windows,
    });
    return result;
});

// ── evidence-expiry-monitor ──────────────────────────────────────────

executorRegistry.register('evidence-expiry-monitor', async (payload) => {
    const { runEvidenceExpiryMonitor } = await import('./evidence-expiry-monitor');
    const { result } = await runEvidenceExpiryMonitor({
        tenantId: payload.tenantId,
        windows: payload.windows,
    });
    return result;
});

// ── evidence-stale-review-sweep ──────────────────────────────────────
//
// Scheduled at 06:30 UTC, thirty minutes BEFORE `notification-dispatch`.
// That ordering is the point: the sweep flips past-due APPROVED evidence to
// NEEDS_REVIEW, and the 07:00 dispatch is what tells the owner. Run it after,
// and every owner learns a day late.

executorRegistry.register('evidence-stale-review-sweep', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runEvidenceStaleReviewSweep } = await import(
        '@/app-layer/usecases/evidence-stale-review-sweep'
    );
    const result = await runEvidenceStaleReviewSweep({ tenantId: payload.tenantId });
    return makeResult(
        'evidence-stale-review-sweep', startedAt, startMs,
        result.transitioned, result.transitioned, 0,
        { transitioned: result.transitioned },
    );
});

// ── notification-outbox-flush ────────────────────────────────────────
//
// The outbox's OWN drain, every ten minutes. It used to have none: the only
// scheduled `processOutbox` call was the tail of `daily-evidence-expiry` at
// 06:00, behind three unguarded awaits, so a notification enqueued at 05:00 by
// the leaver pass waited an hour at best and ~25 hours if an unrelated evidence
// sweep threw first. See the module header for why a ten-minute cadence cannot
// double-send.
//
// `tenantId` and `limit` are NAMED rather than the payload spread: an absent
// tenantId is the platform-wide drain and a present one is an operator
// re-running a single tenant, and a payload forwarded opaquely is how a
// tenant-scoped run silently becomes an all-tenant send.

executorRegistry.register('notification-outbox-flush', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runNotificationOutboxFlush } = await import('./notification-outbox-flush');
    const r = await runNotificationOutboxFlush({
        tenantId: payload.tenantId,
        limit: payload.limit,
    });
    // `scanned` is every row this pass took responsibility for, `actioned` the
    // ones that left as mail. `skipped` covers both a tenant that has since
    // switched notifications off and a row another pass had already claimed —
    // neither is a failure, and counting either as one would make the ordinary
    // overlap of two ticks look like an incident.
    return makeResult(
        'notification-outbox-flush', startedAt, startMs,
        r.sent + r.failed + r.skipped, r.sent, r.skipped,
        { sent: r.sent, failed: r.failed, skipped: r.skipped },
    );
});

// ── audit-outbox-flush ───────────────────────────────────────────────
//
// #2657. When the hash chain cannot take an AUTHZ_DENIED entry, the write
// goes to `AuditOutbox` instead so the record is durable before the response.
// This is the out-of-band half that turns those rows back into chain entries.
//
// IT MUST BE SCHEDULED FOR THE FIX TO BE A FIX. A queued entry is durable but
// not yet evidence; without a drain the outbox is a table that only ever
// grows, and the denial still never reaches the trail. The cadence is five
// minutes because the failure it backs up is lock contention, which clears in
// seconds — the queue should be short-lived, not a parking lot.
//
// `tenantId` and `limit` are NAMED rather than spread, for the same reason as
// the notification drain: a payload forwarded opaquely is how a tenant-scoped
// operator re-run silently becomes an all-tenant pass.

executorRegistry.register('audit-outbox-flush', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runAuditOutboxFlush } = await import('./audit-outbox-flush');
    const r = await runAuditOutboxFlush({
        tenantId: payload.tenantId,
        limit: payload.limit,
    });
    // `applied` is the only one that means an entry reached the chain.
    // `skipped` covers a row another pass had already claimed and a row whose
    // replay failed but has attempts left — neither is an incident, and
    // counting either as a failure would make ordinary overlap look like one.
    return makeResult(
        'audit-outbox-flush', startedAt, startMs,
        r.applied + r.failed + r.skipped, r.applied, r.skipped,
        { applied: r.applied, failed: r.failed, skipped: r.skipped },
    );
});

// ── module-outbox-dispatch ───────────────────────────────────────────
//
// Inflect Business P02.3b. A module writes its event in the transaction of
// its change; this publishes committed events to their `crm-…` / `erp-…`
// consumer, once, and only while the workspace holds the module. It must be
// scheduled for the outbox to deliver anything. `tenantId` and `limit` are
// named, not spread: a tenant-scoped re-run must stay tenant-scoped.

// Islestone module A2d. A module's job needs a workspace in its payload, so a
// module's nightly work is enqueued per workspace by this Platform pass.
executorRegistry.register('module-maintenance-dispatch', async () => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runModuleMaintenanceDispatch } = await import('./module-maintenance-dispatch');
    const r = await runModuleMaintenanceDispatch();
    return makeResult('module-maintenance-dispatch', startedAt, startMs, r.enqueued + r.failed, r.enqueued, r.failed, {
        enqueued: r.enqueued,
        failed: r.failed,
        workspaces: r.workspaces,
        truncated: r.truncated,
    });
});

// Islestone module A2d: the PM purge for one workspace, through the seam into
// `src/lib/modules/pm/jobs`. The admission check above runs first.
executorRegistry.register('pm-work-item-purge', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmWorkItemPurge } = await import('@/lib/modules/pm/jobs');
    const r = await runPmWorkItemPurge({ tenantId });
    return makeResult('pm-work-item-purge', startedAt, startMs, r.items + r.projects, r.items + r.projects, 0, { tenantId, items: r.items, projects: r.projects });
});

// Islestone module A2d: the PM sort-key rebalance for one workspace.
executorRegistry.register('pm-work-item-sortkey-rebalance', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmSortKeyRebalance } = await import('@/lib/modules/pm/jobs');
    const r = await runPmSortKeyRebalance({ tenantId });
    return makeResult('pm-work-item-sortkey-rebalance', startedAt, startMs, r.items, r.items, 0, { tenantId, projects: r.projects, items: r.items });
});

// Islestone module A6b: the PM cycle rollover for one workspace.
executorRegistry.register('pm-cycle-rollover', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmCycleRollover } = await import('@/lib/modules/pm/jobs');
    const r = await runPmCycleRollover({ tenantId });
    return makeResult('pm-cycle-rollover', startedAt, startMs, r.cyclesClosed, r.cyclesClosed, 0, {
        tenantId,
        teams: r.teams,
        cyclesCreated: r.cyclesCreated,
        cyclesClosed: r.cyclesClosed,
        itemsMoved: r.itemsMoved,
    });
});

// Islestone module A7d: the PM repeats for one workspace.
executorRegistry.register('pm-work-item-recurrence', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmWorkItemRecurrence } = await import('@/lib/modules/pm/jobs');
    const r = await runPmWorkItemRecurrence({ tenantId });
    return makeResult('pm-work-item-recurrence', startedAt, startMs, r.rules, r.created, r.held + r.raced + r.failed, {
        tenantId,
        rules: r.rules,
        created: r.created,
        held: r.held,
        raced: r.raced,
        failed: r.failed,
        skippedOccurrences: r.skippedOccurrences,
    });
});

// Islestone module A8: the PM intake's snooze wake and purge for one workspace.
executorRegistry.register('pm-intake-snooze-wake', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmIntakeSnoozeWake } = await import('@/lib/modules/pm/jobs');
    const r = await runPmIntakeSnoozeWake({ tenantId });
    return makeResult('pm-intake-snooze-wake', startedAt, startMs, r.woken, r.woken, 0, { tenantId, woken: r.woken, asked: r.asked });
});

executorRegistry.register('pm-intake-purge', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmIntakePurge } = await import('@/lib/modules/pm/jobs');
    const r = await runPmIntakePurge({ tenantId });
    return makeResult('pm-intake-purge', startedAt, startMs, r.purged, r.purged, 0, { tenantId, purged: r.purged });
});

// Islestone module A12c: the PM due reminders of one workspace, in the morning (`nightlyJobTimes`).
executorRegistry.register('pm-work-item-due', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmWorkItemDue } = await import('@/lib/modules/pm/jobs');
    const r = await runPmWorkItemDue({ tenantId });
    return makeResult('pm-work-item-due', startedAt, startMs, r.items + r.reviewers, r.reminders + r.reviewReminders, 0, { tenantId, ...r });
});

// Islestone module A12e: the PM daily digest of one workspace, after the due reminders (`nightlyJobTimes`).
executorRegistry.register('pm-notification-digest', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmNotificationDigest } = await import('@/lib/modules/pm/jobs');
    const r = await runPmNotificationDigest({ tenantId });
    return makeResult('pm-notification-digest', startedAt, startMs, r.members, r.digests, 0, { tenantId, members: r.members, digests: r.digests });
});

// Islestone module A12g: enqueued nightly by module-maintenance-dispatch.
executorRegistry.register('pm-notification-purge', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmNotificationPurge } = await import('@/lib/modules/pm/jobs');
    const r = await runPmNotificationPurge({ tenantId });
    return makeResult('pm-notification-purge', startedAt, startMs, r.purged, r.purged, 0, { tenantId, purged: r.purged });
});

// Islestone module A9c: one received email, enqueued by the inbound webhook.
executorRegistry.register('pm-intake-email-fetch', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, inboundId } = payload;
    const { runPmIntakeEmailFetch } = await import('@/lib/modules/pm/jobs');
    const outcome = await runPmIntakeEmailFetch({ tenantId, inboundId });
    const stored = outcome === 'REQUEST_CREATED' || outcome === 'FOLLOW_UP_ADDED' ? 1 : 0;
    return makeResult('pm-intake-email-fetch', startedAt, startMs, 1, stored, 1 - stored, { tenantId, inboundId, outcome });
});

// Islestone module A38a: one emailed reply, enqueued by the inbound webhook; the quarter-hourly sweep; the nightly purge.
executorRegistry.register('pm-comment-email-fetch', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, inboundId } = payload;
    const { runPmCommentEmailFetch } = await import('@/lib/modules/pm/jobs');
    const outcome = await runPmCommentEmailFetch({ tenantId, inboundId });
    const posted = outcome === 'POSTED' ? 1 : 0;
    return makeResult('pm-comment-email-fetch', startedAt, startMs, 1, posted, 1 - posted, { tenantId, inboundId, outcome });
});

executorRegistry.register('pm-comment-email-sweep', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmCommentEmailSweep } = await import('@/lib/modules/pm/jobs');
    const { requeued } = await runPmCommentEmailSweep({ tenantId });
    return makeResult('pm-comment-email-sweep', startedAt, startMs, requeued, requeued, 0, { tenantId, requeued });
});

executorRegistry.register('pm-delegate-session-sweep', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmDelegateSessionSweep } = await import('@/lib/modules/pm/jobs');
    const { checked, ended } = await runPmDelegateSessionSweep({ tenantId });
    return makeResult('pm-delegate-session-sweep', startedAt, startMs, checked, ended, checked - ended, { tenantId, checked, ended });
});

executorRegistry.register('pm-access-cleanup', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, projectId } = payload;
    const { runPmAccessCleanup } = await import('@/lib/modules/pm/jobs');
    const r = await runPmAccessCleanup({ tenantId, projectId });
    return makeResult('pm-access-cleanup', startedAt, startMs, r.projects + r.left, r.projects, r.left, { tenantId, ...r });
});

executorRegistry.register('pm-comment-email-purge', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmCommentEmailPurge } = await import('@/lib/modules/pm/jobs');
    const r = await runPmCommentEmailPurge({ tenantId });
    const purged = r.replies + r.addresses;
    return makeResult('pm-comment-email-purge', startedAt, startMs, purged, purged, 0, { tenantId, ...r });
});

// Islestone module A38b: a Slack connection Slack stopped, enqueued by the signed receiver; a disconnected one taken down.
executorRegistry.register('pm-chat-event', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, connectionId } = payload;
    const { runPmChatEvent } = await import('@/lib/modules/pm/jobs');
    const outcome = await runPmChatEvent(payload);
    const stopped = outcome === 'stopped' ? 1 : 0;
    return makeResult('pm-chat-event', startedAt, startMs, 1, stopped, 1 - stopped, { tenantId, connectionId, outcome });
});

executorRegistry.register('pm-chat-teardown', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, connectionId } = payload;
    const { runPmChatTeardown } = await import('@/lib/modules/pm/jobs');
    const outcome = await runPmChatTeardown({ tenantId, connectionId });
    const removed = outcome === 'removed' ? 1 : 0;
    return makeResult('pm-chat-teardown', startedAt, startMs, 1, removed, 1 - removed, { tenantId, connectionId, outcome });
});

// Islestone module A38c: the work items a Slack message links to, previewed. One Slack refused is counted failed, never retried.
executorRegistry.register('pm-chat-preview', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, connectionId } = payload;
    const { runPmChatPreview } = await import('@/lib/modules/pm/jobs');
    const outcome = await runPmChatPreview(payload);
    const previewed = outcome === 'previewed' || outcome === 'prompted' ? 1 : 0;
    return makeResult('pm-chat-preview', startedAt, startMs, 1, previewed, 1 - previewed, { tenantId, connectionId, outcome });
});

// Islestone module A38e: one rule's post to one Slack channel. One Slack refused is counted failed; one put off is a job of its own.
executorRegistry.register('pm-chat-channel-post', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, channelId, executionId, attempt } = payload;
    const { runPmChatChannelPost } = await import('@/lib/modules/pm/jobs');
    const outcome = await runPmChatChannelPost(payload);
    const posted = outcome === 'posted' ? 1 : 0;
    return makeResult('pm-chat-channel-post', startedAt, startMs, 1, posted, 1 - posted, { tenantId, channelId, executionId, attempt, outcome });
});

// Islestone module 6.5b2: one workspace's changed texts, by the quarter hour and by the run before; its nightly upkeep.
executorRegistry.register('pm-knowledge-index', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmKnowledgeIndex } = await import('@/lib/modules/pm/jobs');
    const r = await runPmKnowledgeIndex({ tenantId });
    // Closed, or a workspace that lost the module, has nothing to do. An open index with no
    // store or no embedding service, and a service that fails, do not do their part. No retry:
    // the next quarter hour is one.
    const failed = r.outcome === 'FAILING' || r.outcome === 'VECTOR_STORE_DISABLED' || r.outcome === 'EMBEDDING_NOT_CONFIGURED';
    return makeResult(
        'pm-knowledge-index',
        startedAt,
        startMs,
        r.indexed + r.putOff,
        r.indexed,
        r.putOff,
        { tenantId, status: r.outcome, embedded: r.embedded },
        failed ? { status: 'ERROR', errorMessage: `knowledge index: ${r.outcome}`, noRetry: true } : { status: 'PASSED' },
    );
});

executorRegistry.register('pm-knowledge-upkeep', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmKnowledgeUpkeep } = await import('@/lib/modules/pm/jobs');
    const r = (await runPmKnowledgeUpkeep({ tenantId })) ?? { added: 0, outdated: 0, orphans: 0 };
    const done = r.added + r.outdated + r.orphans;
    return makeResult('pm-knowledge-upkeep', startedAt, startMs, done, done, 0, { tenantId, ...r });
});

// Islestone module A24: the PM pages' purge and sort-key rebalance for one workspace.
executorRegistry.register('pm-page-purge', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmPagePurge } = await import('@/lib/modules/pm/jobs');
    const r = await runPmPagePurge({ tenantId });
    return makeResult('pm-page-purge', startedAt, startMs, r.pages, r.pages, 0, { tenantId, pages: r.pages, groups: r.groups });
});

// Islestone module A27a: one workspace's automatic page versions thinned by age.
executorRegistry.register('pm-page-version-compaction', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmPageVersionCompaction } = await import('@/lib/modules/pm/jobs');
    const r = await runPmPageVersionCompaction({ tenantId });
    return makeResult('pm-page-version-compaction', startedAt, startMs, r.versions, r.versions, 0, { tenantId, pages: r.pages, versions: r.versions });
});

// Islestone module A11a: one workspace's search vectors, nightly or as the admin who asked.
executorRegistry.register('pm-search-index-rebuild', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, force, requestedByUserId } = payload;
    const { runPmSearchIndexRebuild } = await import('@/lib/modules/pm/jobs');
    const run = await runPmSearchIndexRebuild({ tenantId, force, requestedByUserId });
    if (run.outcome === 'refused') {
        // The admin who asked left or lost the key: nothing ran, and a retry would not change it.
        return makeResult('pm-search-index-rebuild', startedAt, startMs, 0, 0, 0, { tenantId, status: run.outcome }, { status: 'ERROR', errorMessage: 'search index rebuild: refused', noRetry: true });
    }
    const { descriptions, comments, pageBodies, pageComments, fileNames } = run.result;
    const written = descriptions + comments + pageBodies + pageComments + fileNames;
    return makeResult('pm-search-index-rebuild', startedAt, startMs, written, written, 0, { tenantId, ...run.result }, { status: 'PASSED' });
});

executorRegistry.register('pm-page-sortkey-rebalance', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmPageSortKeyRebalance } = await import('@/lib/modules/pm/jobs');
    const r = await runPmPageSortKeyRebalance({ tenantId });
    return makeResult('pm-page-sortkey-rebalance', startedAt, startMs, r.pages, r.pages, 0, { tenantId, groups: r.groups, pages: r.pages });
});

// Islestone module A20d: the PM reminder of last week's time not submitted, in the morning (`nightlyJobTimes`); it reminds on a Monday only.
executorRegistry.register('pm-timesheet-reminder', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmTimesheetReminder } = await import('@/lib/modules/pm/jobs');
    const r = await runPmTimesheetReminder({ tenantId });
    return makeResult('pm-timesheet-reminder', startedAt, startMs, r.reminded, r.reminded, 0, { tenantId, reminded: r.reminded });
});

// Islestone module A16: the PM goals' and initiatives' purge for one workspace.
executorRegistry.register('pm-goal-purge', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmGoalPurge } = await import('@/lib/modules/pm/jobs');
    const r = await runPmGoalPurge({ tenantId });
    const purged = r.goals + r.initiatives;
    return makeResult('pm-goal-purge', startedAt, startMs, purged, purged, 0, { tenantId, ...r });
});

// Islestone module A18a: the modules' jobs that cannot wait for the night, per workspace.
executorRegistry.register('module-quarter-hour-dispatch', async () => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runModuleQuarterHourDispatch } = await import('./module-quarter-hour-dispatch');
    const r = await runModuleQuarterHourDispatch();
    return makeResult('module-quarter-hour-dispatch', startedAt, startMs, r.enqueued + r.failed, r.enqueued, r.failed, {
        enqueued: r.enqueued,
        failed: r.failed,
        workspaces: r.workspaces,
        truncated: r.truncated,
    });
});

// Islestone module A18a: the PM calendar sync's dispatch, one connection's run and one connection's teardown.
executorRegistry.register('pm-calendar-sync-dispatch', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmCalendarSyncDispatch } = await import('@/lib/modules/pm/jobs');
    const r = await runPmCalendarSyncDispatch({ tenantId });
    return makeResult('pm-calendar-sync-dispatch', startedAt, startMs, r.runs + r.teardowns, r.runs + r.teardowns, 0, { tenantId, ...r });
});

executorRegistry.register('pm-calendar-sync-connection', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, connectionId } = payload;
    const { runPmCalendarSyncConnection } = await import('@/lib/modules/pm/jobs');
    const r = await runPmCalendarSyncConnection({ tenantId, connectionId });
    // A token the provider refused, or an event it did, is not a pass. Not retried: a refused
    // token needs the member, and the next quarter of an hour tries a failed event again.
    const refused = r.outcome === 'revoked' || r.outcome === 'failed';
    return makeResult(
        'pm-calendar-sync-connection',
        startedAt,
        startMs,
        r.pushed + r.failures,
        r.pushed,
        r.failures,
        { tenantId, connectionId, status: r.outcome, pushed: r.pushed, failures: r.failures },
        refused ? { status: 'ERROR', errorMessage: `calendar sync: ${r.outcome}`, noRetry: true } : { status: 'PASSED' },
    );
});

executorRegistry.register('pm-calendar-teardown', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, connectionId } = payload;
    const { runPmCalendarTeardown } = await import('@/lib/modules/pm/jobs');
    const r = await runPmCalendarTeardown({ tenantId, connectionId });
    return makeResult('pm-calendar-teardown', startedAt, startMs, r.deleted + r.remaining, r.deleted, r.remaining, { tenantId, connectionId, ...r });
});

// Islestone module A31a: one uploaded file's check, a workspace's file sweep and its attachment purge.
executorRegistry.register('pm-file-check', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, uploadId } = payload;
    const { runPmFileCheck } = await import('@/lib/modules/pm/jobs');
    const outcome = (await runPmFileCheck({ tenantId, uploadId }))?.outcome ?? 'CLOSED';
    // A file refused, quarantined or held is the check working. The bytes lost
    // is not, nor a deployment with no store; neither is retried here: the
    // sweep queues a check that may still answer.
    const failed = outcome === 'LOST' || outcome === 'NO_STORAGE';
    return makeResult(
        'pm-file-check',
        startedAt,
        startMs,
        1,
        failed ? 0 : 1,
        failed ? 1 : 0,
        { tenantId, uploadId, status: outcome },
        failed ? { status: 'ERROR', errorMessage: `file check: ${outcome}`, noRetry: true } : { status: 'PASSED' },
    );
});

// Islestone module A31b: one available image's thumbnail and stripped preview copy.
executorRegistry.register('pm-file-thumbnail', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, storedFileId } = payload;
    const { runPmFileThumbnail } = await import('@/lib/modules/pm/jobs');
    const outcome = (await runPmFileThumbnail({ tenantId, storedFileId })) ?? 'CLOSED';
    // An image that cannot be read has no copies and is still downloaded: the
    // job did its work. A store that does not answer throws, and is retried.
    return makeResult('pm-file-thumbnail', startedAt, startMs, 1, outcome === 'MADE' ? 1 : 0, 0, { tenantId, storedFileId, status: outcome }, { status: 'PASSED' });
});

// Islestone module A32b: one held file scanned again, as the person who asked.
executorRegistry.register('pm-file-recheck', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, storedFileId, attachmentId, requestedByUserId } = payload;
    const { runPmFileRecheck } = await import('@/lib/modules/pm/jobs');
    const outcome = (await runPmFileRecheck({ tenantId, storedFileId, attachmentId, requestedByUserId })) ?? 'CLOSED';
    // A file still held is the re-check working. Bytes that are not the ones
    // that were checked are not, nor a scanner that is missing or did not
    // answer, nor a person who left: none is retried here, and nothing changed.
    const failed = outcome === 'MISMATCH' || outcome === 'NO_SCANNER' || outcome === 'NO_ANSWER' || outcome === 'REFUSED';
    return makeResult(
        'pm-file-recheck',
        startedAt,
        startMs,
        1,
        outcome === 'CLEAN' || outcome === 'QUARANTINED' ? 1 : 0,
        failed ? 1 : 0,
        { tenantId, storedFileId, status: outcome },
        failed ? { status: 'ERROR', errorMessage: `file re-check: ${outcome}`, noRetry: true } : { status: 'PASSED' },
    );
});

// Islestone module A32f: a completed checklist record's PDF, drawn and filed on the record.
executorRegistry.register('pm-checklist-record-pdf', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, recordId, rerender } = payload;
    const { runPmChecklistRecordPdf } = await import('@/lib/modules/pm/jobs');
    const outcome = (await runPmChecklistRecordPdf({ tenantId, recordId, rerender }))?.outcome ?? 'CLOSED';
    // A record that has its PDF already, or is gone, needs none: the job did its
    // work. A store that does not answer throws, and is retried.
    return makeResult('pm-checklist-record-pdf', startedAt, startMs, 1, outcome === 'FILED' ? 1 : 0, 0, { tenantId, recordId, status: outcome }, { status: 'PASSED' });
});

// Islestone module A33e: a completed checklist record's people, told once; with no record named, those nobody was told of.
executorRegistry.register('pm-checklist-record-send', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, recordId } = payload;
    const { runPmChecklistRecordSend } = await import('@/lib/modules/pm/jobs');
    const r = await runPmChecklistRecordSend({ tenantId, recordId });
    // A record whose people were told already, or that is gone, needs nothing. One
    // the quarter hour's run could not send is an error, so the run is tried again.
    return makeResult(
        'pm-checklist-record-send',
        startedAt,
        startMs,
        r.due,
        r.sent,
        r.failed,
        { tenantId, recordId, status: r.status, due: r.due, sent: r.sent, failed: r.failed },
        r.failed > 0 ? { status: 'ERROR', errorMessage: `checklist records not sent: ${r.failed}` } : { status: 'PASSED' },
    );
});

// Islestone module 7.4c: the drafts of the status reports whose period has ended, each for its named writer.
executorRegistry.register('pm-status-report-draft', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmStatusReportDraft } = await import('@/lib/modules/pm/jobs');
    const r = await runPmStatusReportDraft({ tenantId });
    // A report whose writer may no longer write it is held, which its card says; one whose
    // draft could not be started is an error, so the run is tried again.
    return makeResult(
        'pm-status-report-draft',
        startedAt,
        startMs,
        r.due,
        r.started,
        r.withoutWriter,
        { tenantId, due: r.due, started: r.started, withoutWriter: r.withoutWriter, failed: r.failed },
        r.failed > 0 ? { status: 'ERROR', errorMessage: `status report drafts not started: ${r.failed}` } : { status: 'PASSED' },
    );
});

// Islestone module 7.4c: a filed status report, sent to its recipient list once; with no report named, those whose sending is owed.
executorRegistry.register('pm-status-report-send', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, reportId } = payload;
    const { runPmStatusReportSend } = await import('@/lib/modules/pm/jobs');
    const r = await runPmStatusReportSend({ tenantId, reportId });
    // A report that was sent already, or whose deployment closed the switch, needs nothing.
    // One the quarter hour's run could not send is an error, so the run is tried again.
    return makeResult(
        'pm-status-report-send',
        startedAt,
        startMs,
        r.due,
        r.sent,
        r.failed,
        { tenantId, reportId, status: r.status, due: r.due, sent: r.sent, failed: r.failed },
        r.failed > 0 ? { status: 'ERROR', errorMessage: `status reports not sent: ${r.failed}` } : { status: 'PASSED' },
    );
});

// Islestone module A34j: an electrical design's documentation pack, drawn and filed on its canvas as the person who asked.
executorRegistry.register('pm-electrical-pack-pdf', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, pageId, requestedByUserId } = payload;
    const { runPmElectricalPackPdf } = await import('@/lib/modules/pm/jobs');
    const outcome = (await runPmElectricalPackPdf({ tenantId, pageId, requestedByUserId }))?.outcome ?? 'CLOSED';
    // Files nothing when the canvas went, was archived or is no longer an
    // electrical design, or files closed: there is no pack to draw. Somebody
    // who may no longer ask, and a missing store, are errors, not retried.
    const failed = outcome === 'REFUSED' || outcome === 'NO_STORAGE';
    return makeResult(
        'pm-electrical-pack-pdf',
        startedAt,
        startMs,
        1,
        outcome === 'FILED' ? 1 : 0,
        failed ? 1 : 0,
        { tenantId, pageId, status: outcome },
        failed ? { status: 'ERROR', errorMessage: `documentation pack PDF: ${outcome}`, noRetry: true } : { status: 'PASSED' },
    );
});

executorRegistry.register('pm-file-sweep', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmFileSweep } = await import('@/lib/modules/pm/jobs');
    const r = await runPmFileSweep({ tenantId });
    const done = r.queued + r.expired + r.removed + r.pdfs + r.leftovers;
    return makeResult('pm-file-sweep', startedAt, startMs, done + r.kept, done, r.kept, { tenantId, ...r });
});

executorRegistry.register('pm-attachment-purge', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmAttachmentPurge } = await import('@/lib/modules/pm/jobs');
    const r = await runPmAttachmentPurge({ tenantId });
    const purged = r.files + r.heldAttachments + r.removedAttachments + r.exports;
    // An export whose files the store would not delete is an error, so the run is tried again.
    return makeResult(
        'pm-attachment-purge',
        startedAt,
        startMs,
        purged + r.exportsLeft,
        purged,
        r.exportsLeft,
        { tenantId, ...r },
        r.exportsLeft > 0 ? { status: 'ERROR', errorMessage: `expired exports whose files are still there: ${r.exportsLeft}` } : { status: 'PASSED' },
    );
});

// Islestone module 8.3a: an export of all of a workspace's project data; with no export named, those whose job was lost are asked for again.
executorRegistry.register('pm-workspace-export', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, exportId } = payload;
    const { runPmWorkspaceExport } = await import('@/lib/modules/pm/jobs');
    const r = await runPmWorkspaceExport({ tenantId, exportId });
    // Given up after several runs is an error for whoever runs the deployment; it is over, so nothing is retried.
    // Somebody who may not export any more is the refusal working. Both are told on the export's own row.
    const failure = r.outcome === 'FAILED' ? r.failure : undefined;
    return makeResult(
        'pm-workspace-export',
        startedAt,
        startMs,
        r.outcome === 'SWEPT' ? r.asked : 1,
        r.outcome === 'READY' ? 1 : 0,
        0,
        { tenantId, exportId, status: r.outcome, failure, ...(r.outcome === 'READY' ? { parts: r.parts, records: r.records } : {}) },
        failure === 'GAVE_UP' ? { status: 'ERROR', errorMessage: 'workspace export: GAVE_UP', noRetry: true } : { status: 'PASSED' },
    );
});

// Islestone module A35b: one automation event's rules, a rule that follows another, and a workspace's sweep and purge.
executorRegistry.register('pm-automation-event-dispatch', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, eventId } = payload;
    const { runPmAutomationEventDispatch } = await import('@/lib/modules/pm/jobs');
    const r = await runPmAutomationEventDispatch({ tenantId, eventId });
    // An action its usecase refused is the rule's own FAILED row, told there; the
    // event was handled. One given up was not, and no retry would change it.
    const ran = r.outcome === 'handled' ? r.runs.filter((run) => run.kind === 'recorded') : [];
    const refused = ran.filter((run) => run.kind === 'recorded' && run.status === 'FAILED').length;
    return makeResult(
        'pm-automation-event-dispatch',
        startedAt,
        startMs,
        ran.length,
        ran.length - refused,
        refused,
        { tenantId, eventId, status: r.outcome },
        r.outcome === 'given_up' ? { status: 'ERROR', errorMessage: `automation event: ${r.reason}`, noRetry: true } : { status: 'PASSED' },
    );
});

executorRegistry.register('pm-automation-rule-chain-dispatch', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, ruleId, sourceExecutionId, branch } = payload;
    const { runPmAutomationRuleChainDispatch } = await import('@/lib/modules/pm/jobs');
    const r = await runPmAutomationRuleChainDispatch({ tenantId, ruleId, sourceExecutionId, branch });
    const failed = r?.kind === 'recorded' && r.status === 'FAILED' ? 1 : 0;
    const ran = r?.kind === 'recorded' ? 1 : 0;
    // As above: a refused action is the rule's own FAILED row, and a rule turned
    // off meanwhile is not run, as its owner asked. Neither is the job's failure.
    return makeResult(
        'pm-automation-rule-chain-dispatch',
        startedAt,
        startMs,
        ran,
        ran - failed,
        failed,
        { tenantId, ruleId, sourceExecutionId, status: r?.kind === 'recorded' ? r.status : (r?.kind ?? 'off') },
        { status: 'PASSED' },
    );
});

// Islestone module A35d: a rule a person ran by hand.
executorRegistry.register('pm-automation-execution-run', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, executionId } = payload;
    const { runPmAutomationExecutionRun } = await import('@/lib/modules/pm/jobs');
    const r = await runPmAutomationExecutionRun({ tenantId, executionId });
    const ran = r.kind === 'recorded' ? 1 : 0;
    const failed = r.kind === 'recorded' && r.status === 'FAILED' ? 1 : 0;
    // As above: a refused action is the execution's own FAILED row, and one cancelled before it began does nothing.
    return makeResult('pm-automation-execution-run', startedAt, startMs, ran, ran - failed, failed, { tenantId, executionId, status: r.kind === 'recorded' ? r.status : r.kind }, { status: 'PASSED' });
});

executorRegistry.register('pm-automation-sweep', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmAutomationSweep } = await import('@/lib/modules/pm/jobs');
    const r = await runPmAutomationSweep({ tenantId });
    const done = r.recurringFired + r.recurringSkipped + r.timedOut + r.neverStarted + r.queued;
    const failed = r.recurringFailed + r.notQueued;
    return makeResult('pm-automation-sweep', startedAt, startMs, done + failed, done, failed, { tenantId, ...r });
});

// Islestone module A36a: a workspace's rules on a date, as the day begins (`nightlyJobTimes`).
executorRegistry.register('pm-automation-date-sweep', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmAutomationDateSweep } = await import('@/lib/modules/pm/jobs');
    const r = await runPmAutomationDateSweep({ tenantId });
    return makeResult('pm-automation-date-sweep', startedAt, startMs, r.rules, r.rules - r.failed, r.failed, { tenantId, ...r }, r.failed > 0 ? { status: 'ERROR', errorMessage: `automation date sweep: ${r.failed} of ${r.rules} rules not fired` } : { status: 'PASSED' });
});

executorRegistry.register('pm-automation-purge', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmAutomationPurge } = await import('@/lib/modules/pm/jobs');
    const r = await runPmAutomationPurge({ tenantId });
    const purged = r.executions + r.usageRows + r.events;
    return makeResult('pm-automation-purge', startedAt, startMs, purged, purged, 0, { tenantId, ...r });
});

executorRegistry.register('pm-api-idempotency-purge', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmApiIdempotencyPurge } = await import('@/lib/modules/pm/jobs');
    const { purged } = await runPmApiIdempotencyPurge({ tenantId });
    return makeResult('pm-api-idempotency-purge', startedAt, startMs, purged, purged, 0, { tenantId, purged });
});

executorRegistry.register('pm-webhook-delivery', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, deliveryId } = payload;
    const { runPmWebhookDelivery } = await import('@/lib/modules/pm/jobs');
    const outcome = await runPmWebhookDelivery({ tenantId, deliveryId });
    const sent = outcome.kind === 'settled' ? 1 : 0;
    return makeResult('pm-webhook-delivery', startedAt, startMs, 1, sent, 1 - sent, { tenantId, deliveryId, outcome: outcome.kind });
});

executorRegistry.register('pm-webhook-upkeep', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmWebhookUpkeep } = await import('@/lib/modules/pm/jobs');
    const r = await runPmWebhookUpkeep({ tenantId });
    const done = r.leasesTakenBack + r.requeued + r.held;
    return makeResult('pm-webhook-upkeep', startedAt, startMs, done, done, 0, { tenantId, ...r });
});

executorRegistry.register('pm-webhook-purge', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmWebhookPurge } = await import('@/lib/modules/pm/jobs');
    const { purged } = await runPmWebhookPurge({ tenantId });
    return makeResult('pm-webhook-purge', startedAt, startMs, purged, purged, 0, { tenantId, purged });
});

executorRegistry.register('pm-import-dry-run', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, importId } = payload;
    const { runPmImportDryRun } = await import('@/lib/modules/pm/jobs');
    const r = await runPmImportDryRun({ tenantId, importId });
    return makeResult('pm-import-dry-run', startedAt, startMs, r.rows, r.rows, r.outcome === 'done' ? 0 : 1, { tenantId, importId, outcome: r.outcome });
});

executorRegistry.register('pm-import-write', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, importId, ordinal } = payload;
    const { runPmImportWrite } = await import('@/lib/modules/pm/jobs');
    const r = await runPmImportWrite({ tenantId, importId, ordinal });
    return makeResult('pm-import-write', startedAt, startMs, r.rows, r.rows, r.outcome === 'next' || r.outcome === 'done' ? 0 : 1, { tenantId, importId, ordinal, outcome: r.outcome });
});

executorRegistry.register('pm-import-undo', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, importId } = payload;
    const { runPmImportUndo } = await import('@/lib/modules/pm/jobs');
    const r = await runPmImportUndo({ tenantId, importId });
    return makeResult('pm-import-undo', startedAt, startMs, r.rows, r.rows, r.outcome === 'done' ? 0 : 1, { tenantId, importId, outcome: r.outcome });
});

executorRegistry.register('pm-import-watchdog', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmImportWatchdog } = await import('@/lib/modules/pm/jobs');
    const { restarted, leftovers } = await runPmImportWatchdog({ tenantId });
    return makeResult('pm-import-watchdog', startedAt, startMs, restarted + leftovers, restarted + leftovers, 0, { tenantId, restarted, leftovers });
});

executorRegistry.register('pm-import-staged-purge', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmImportStagedPurge } = await import('@/lib/modules/pm/jobs');
    const r = await runPmImportStagedPurge({ tenantId });
    return makeResult('pm-import-staged-purge', startedAt, startMs, r.purged, r.purged, 0, { tenantId, ...r });
});

executorRegistry.register('pm-import-source-expiry', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runPmImportSourceExpiry } = await import('@/lib/modules/pm/jobs');
    const { removed } = await runPmImportSourceExpiry({ tenantId });
    return makeResult('pm-import-source-expiry', startedAt, startMs, removed, removed, 0, { tenantId, removed });
});

executorRegistry.register('module-outbox-dispatch', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runModuleOutboxDispatch } = await import('./module-outbox-dispatch');
    const r = await runModuleOutboxDispatch({ tenantId: payload.tenantId, limit: payload.limit });
    // A held-back event is the outbox working (the module was withdrawn), and
    // a row left for the next pass is not lost, so neither counts as failed.
    return makeResult(
        'module-outbox-dispatch', startedAt, startMs,
        r.published + r.heldBack + r.publishFailed, r.published, r.heldBack + r.publishFailed,
        {
            published: r.published,
            heldBack: r.heldBack,
            deferredNewerPolicy: r.deferredNewerPolicy,
            deferredNewerContract: r.deferredNewerContract,
            publishFailed: r.publishFailed,
            staleUnconsumed: r.staleUnconsumed,
            purged: r.purged,
        },
    );
});

// ── task-reminder-dispatch ───────────────────────────────────────────
//
// Inflect Business P05.3. A module task's reminder row is written in the
// transaction of the task change; this sends the due ones as in-app notices,
// each decided again as its recipient. A declined reminder (a passed
// deadline, a recipient who left) is the engine working, and a row left for
// the next pass is not lost, so neither counts as failed. `tenantId` and
// `limit` are named, not spread: a tenant-scoped re-run must stay
// tenant-scoped.

executorRegistry.register('task-reminder-dispatch', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runTaskReminderDispatch } = await import('./task-reminder-dispatch');
    const r = await runTaskReminderDispatch({ tenantId: payload.tenantId, limit: payload.limit });
    return makeResult(
        'task-reminder-dispatch', startedAt, startMs,
        r.sent + r.deferred + r.cancelled + r.skipped + r.left + r.failed,
        r.sent + r.deferred + r.cancelled + r.skipped,
        r.left + r.failed,
        { paused: r.paused, sent: r.sent, deferred: r.deferred, cancelled: r.cancelled, skipped: r.skipped, left: r.left, failed: r.failed },
    );
});

// ── task-reminder-rebuild ────────────────────────────────────────────
//
// Inflect Business P05.3. Re-derive waiting reminders from the current task
// versions, each person's as that person. A named `tenantId` rebuilds that
// workspace only; the scheduled pass rebuilds every workspace that holds a
// module.

executorRegistry.register('task-reminder-rebuild', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runTaskReminderRebuild } = await import('./task-reminder-rebuild');
    const r = await runTaskReminderRebuild({ tenantId: payload.tenantId });
    return makeResult(
        'task-reminder-rebuild', startedAt, startMs,
        r.workspaces, r.workspaces - r.failedWorkspaces, r.failedWorkspaces,
        { workspaces: r.workspaces, people: r.people, pending: r.pending, cancelled: r.cancelled, truncated: r.truncated, failedWorkspaces: r.failedWorkspaces },
    );
});

// ── module-subscription-lifecycle ────────────────────────────────────
//
// Inflect Business P12.2c. A platform pass over every organization's module
// subscriptions: no tenant to name, because a subscription is the
// organization's (each workspace's notices are written in its own audit
// context). Refuses nothing: an ending the brake paused, a subscription a
// later event moved first, and a notice already sent are the pass working,
// each counted; a subscription or organization that failed is counted and
// left for the next day, an organization that Stripe could not be asked about
// (8.7c) as well.

executorRegistry.register('module-subscription-lifecycle', async () => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runModuleSubscriptionLifecycle } = await import('./module-subscription-lifecycle');
    const r = await runModuleSubscriptionLifecycle();
    const failed = r.cardPayments.failed + r.offboarding.failed + r.failedOrganizations;
    return makeResult(
        'module-subscription-lifecycle', startedAt, startMs,
        r.subscriptions, r.cardPayments.recorded + r.offboarding.ended + r.bells, failed,
        {
            organizations: r.organizations,
            truncated: r.truncated,
            cardPaymentsCompared: r.cardPayments.compared,
            cardPaymentsRecorded: r.cardPayments.recorded,
            cardPaymentsForNothing: r.cardPayments.paidForNothing,
            cardPaymentsFailed: r.cardPayments.failed,
            cardPaymentsGaveUp: r.cardPayments.gaveUp,
            offboardingPaused: r.offboarding.paused,
            ended: r.offboarding.ended,
            notEnded: r.offboarding.notEnded,
            notices: r.notices,
            bells: r.bells,
            audienceTruncated: r.audienceTruncated,
            failedSubscriptions: r.offboarding.failed,
            failedOrganizations: r.failedOrganizations,
        },
    );
});

// ── crm-deal-stage-changed ───────────────────────────────────────────
//
// Inflect Business P04.1. CRM's consumer of its own deal-stage events, through
// the seam into `src/lib/modules/crm/jobs`. The admission check above runs
// first, so a workspace that no longer holds CRM applies nothing. Every
// outcome is a success: an event already applied, or one that changes
// nothing, is the consumer working; a failure throws and is retried.

executorRegistry.register('crm-deal-stage-changed', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    // The event names its workspace; the consumer reads and writes that
    // workspace alone, in its own tenant context, and the result says which.
    const { tenantId, outboxEventId } = payload;
    const { runCrmDealStageChanged } = await import('@/lib/modules/crm/jobs');
    const outcome = await runCrmDealStageChanged(payload);
    const applied = outcome === 'ACCOUNT_BECAME_CUSTOMER' ? 1 : 0;
    return makeResult('crm-deal-stage-changed', startedAt, startMs, 1, applied, 1 - applied, {
        outcome,
        tenantId,
        outboxEventId,
    });
});

// ── crm-channel-sync ─────────────────────────────────────────────────
//
// Inflect Business P08.2, P08.3. Reads one team mailbox into CRM's inbox, or
// one calendar's busy times into CRM, as one published request from the CRM
// outbox asks, through the seam into
// `src/lib/modules/crm/jobs`. The admission check above runs first, so a
// workspace that no longer holds CRM reads nothing. A revoked, paused or
// overtaken connection is the synchronisation stopping as it should, reported
// as its `outcome`; a provider that failed is recorded on the connection and
// reported as an ERROR without a retry (the next request reads it again); a
// failure of our own throws and is retried, which writes nothing twice.

executorRegistry.register('crm-channel-sync', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, outboxEventId } = payload;
    const { runCrmChannelSync } = await import('@/lib/modules/crm/jobs');
    const outcome = await runCrmChannelSync(payload);
    const read = outcome === 'SYNCED' || outcome === 'MORE_TO_READ' ? 1 : 0;
    const providerFailed = outcome === 'PROVIDER_FAILED' || outcome === 'GRANT_REVOKED';
    return makeResult(
        'crm-channel-sync',
        startedAt,
        startMs,
        1,
        read,
        1 - read,
        { outcome, tenantId, outboxEventId },
        providerFailed
            ? { status: 'ERROR', errorMessage: `The mailbox or calendar provider answered ${outcome}`, noRetry: true }
            : { status: 'PASSED' },
    );
});

// ── crm-mail-reply-send ──────────────────────────────────────────────
//
// Inflect Business P08.2. Sends one queued inbox reply, as one published
// event from the CRM outbox asks, through the seam into
// `src/lib/modules/crm/jobs`. The admission check above runs first. A reply
// refused when the job asked again (the author's standing, the mailbox, a
// suppressed recipient) or cancelled is the outbox working, reported as its
// `outcome`; one the provider would not send is an ERROR without a retry;
// one whose outcome is unknown waits for a person and is never retried.

executorRegistry.register('crm-mail-reply-send', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, outboxEventId } = payload;
    const { runCrmMailReplySend } = await import('@/lib/modules/crm/jobs');
    const outcome = await runCrmMailReplySend(payload);
    const sent = outcome === 'SENT' ? 1 : 0;
    const providerFailed = outcome === 'FAILED' || outcome === 'UNKNOWN';
    return makeResult(
        'crm-mail-reply-send',
        startedAt,
        startMs,
        1,
        sent,
        1 - sent,
        { outcome, tenantId, outboxEventId },
        providerFailed
            ? { status: 'ERROR', errorMessage: `The inbox reply settled ${outcome}`, noRetry: true }
            : { status: 'PASSED' },
    );
});

// ── crm-campaign-dispatch ────────────────────────────────────────────
//
// Inflect Business P09.2a2. Sends one batch of a sending campaign to the
// simulated marketing sink, as one published event from the CRM outbox asks,
// through the seam into `src/lib/modules/crm/jobs`. The admission check above
// runs first. A recipient skipped or refused, and a campaign that paused
// itself (the brake, a hold after a restore, its form unpublished), are the
// dispatcher working, reported as its `outcome`.

executorRegistry.register('crm-campaign-dispatch', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, outboxEventId } = payload;
    const { runCrmCampaignDispatch } = await import('@/lib/modules/crm/jobs');
    const run = await runCrmCampaignDispatch(payload);
    const settled = run.accepted + run.refused + run.skipped;
    return makeResult(
        'crm-campaign-dispatch',
        startedAt,
        startMs,
        settled,
        run.accepted,
        run.refused + run.skipped,
        { outcome: run.outcome, pauseCode: run.pauseCode, more: run.more, tenantId, outboxEventId },
        { status: 'PASSED' },
    );
});

// ── crm-marketing-optout-push ────────────────────────────────────────
//
// Inflect Business P09.2a2. Tells the marketing sink about one e-mail
// suppression, lift, consent withdrawal or grant, as one published event from
// the CRM outbox asks. The sink keeps each fact once, by its id.

executorRegistry.register('crm-marketing-optout-push', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, outboxEventId } = payload;
    const { runCrmMarketingOptOutPush } = await import('@/lib/modules/crm/jobs');
    const { outcome, pushed } = await runCrmMarketingOptOutPush(payload);
    return makeResult(
        'crm-marketing-optout-push',
        startedAt,
        startMs,
        1,
        pushed,
        pushed > 0 ? 0 : 1,
        { outcome, pushed, tenantId, outboxEventId },
        { status: 'PASSED' },
    );
});

// ── crm-marketing-sink-events ────────────────────────────────────────
//
// Inflect Business P09.3a. Records what the marketing sink reported about
// the messages it accepted (a delivery, a delay, a hard bounce, a complaint,
// an unsubscribe), each once, by the sink's own id: a bounce or a complaint
// stops the address, an unsubscribe withdraws consent. An event recorded
// before (a duplicate, or another run first) is counted, never refused.

executorRegistry.register('crm-marketing-sink-events', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, outboxEventId } = payload;
    const { runCrmMarketingSinkEvents } = await import('@/lib/modules/crm/jobs');
    const run = await runCrmMarketingSinkEvents(payload);
    return makeResult(
        'crm-marketing-sink-events',
        startedAt,
        startMs,
        run.recorded + run.duplicates,
        run.recorded,
        run.duplicates,
        { outcome: run.outcome, recorded: run.recorded, duplicates: run.duplicates, more: run.more, tenantId, outboxEventId },
        { status: 'PASSED' },
    );
});

// ── crm-automation-sweep ─────────────────────────────────────────────
//
// Inflect Business P11.3a. Sweeps one workspace's enabled CRM rules: plans
// each as its author and emits one CRM_DEAL_IDLE event per deal due a
// follow-up. It creates nothing itself; the event dispatcher and CRM's
// declared action do, deciding again. A rule that failed to sweep is logged
// and counted; the next run sweeps it again.

executorRegistry.register('crm-automation-sweep', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runCrmAutomationSweep } = await import('@/lib/modules/crm/jobs');
    const run = await runCrmAutomationSweep(payload);
    const emitted = run.rules.reduce((n, r) => n + r.eventsEmitted, 0);
    return makeResult(
        'crm-automation-sweep',
        startedAt,
        startMs,
        run.rules.length + run.failed,
        run.rules.length,
        run.failed,
        { tenantId, rules: run.rules.length, eventsEmitted: emitted, failed: run.failed, truncated: run.truncated },
        run.failed > 0 && run.rules.length === 0
            ? { status: 'ERROR', errorMessage: `every one of ${run.failed} CRM rules failed to sweep` }
            : { status: 'PASSED' },
    );
});

// ── erp-crm-request-answer ───────────────────────────────────────────
//
// Inflect Business. ERP answers a CRM invoice request with the invoice it
// issued (or voided since), by value, through CRM's published contract. It
// asks nothing about CRM: CRM's own job below is not run where CRM is not held.

executorRegistry.register('erp-crm-request-answer', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, outboxEventId } = payload;
    const { runErpCrmRequestAnswer } = await import('@/lib/modules/erp/jobs');
    const outcome = await runErpCrmRequestAnswer(payload);
    const answered = outcome === 'ANSWERED' ? 1 : 0;
    return makeResult('erp-crm-request-answer', startedAt, startMs, 1, answered, 1 - answered, { outcome, tenantId, outboxEventId });
});

// ── crm-invoice-issued ───────────────────────────────────────────────
//
// Inflect Business. CRM records that an invoice request has its invoice. The
// admission check above runs first, so a workspace without CRM records
// nothing. Every outcome is CRM working: an answer already applied, one for no
// intent of this workspace, and one a person must settle are named, not failed.

executorRegistry.register('crm-invoice-issued', async (message) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runCrmInvoiceIssued } = await import('@/lib/modules/crm/jobs');
    const outcome = await runCrmInvoiceIssued(message);
    const applied = outcome === 'LINKED' || outcome === 'IN_REVIEW' || outcome === 'HELD' || outcome === 'VOIDED' ? 1 : 0;
    return makeResult('crm-invoice-issued', startedAt, startMs, 1, applied, 1 - applied, {
        outcome,
        tenantId: message.tenantId,
        documentId: message.documentId,
    });
});

// ── erp-unconfirmed-effect-watch ─────────────────────────────────────
//
// Inflect Business P27. Opens one shared task for each thing ERP sent, or may
// have sent, whose outcome nobody confirmed: for the one record an event
// names, or for a whole workspace once a day. It sends and repeats nothing, so
// every outcome is a success; a failure throws and is retried.

executorRegistry.register('erp-unconfirmed-effect-watch', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId } = payload;
    const { runErpUnconfirmedEffectWatch } = await import('@/lib/modules/erp/jobs');
    const run = await runErpUnconfirmedEffectWatch(payload);
    return makeResult('erp-unconfirmed-effect-watch', startedAt, startMs, run.unconfirmed, run.opened, run.unconfirmed - run.opened, {
        outcome: run.outcome,
        truncated: run.truncated,
        tenantId,
    });
});

// ── erp-authority-check ──────────────────────────────────────────────
//
// Inflect Business P27. After an area of ERP is switched on or handed back,
// compares who should act with the invoice issuer in force and what is still
// open, and opens one task where they disagree. It changes none of them, so a
// disagreement found is the check working, not a failure.

executorRegistry.register('erp-authority-check', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { tenantId, outboxEventId } = payload;
    const { runErpAuthorityCheck } = await import('@/lib/modules/erp/jobs');
    const run = await runErpAuthorityCheck(payload);
    return makeResult('erp-authority-check', startedAt, startMs, 1, run.opened, 1 - run.opened, {
        outcome: run.outcome,
        codes: run.codes,
        tenantId,
        outboxEventId,
    });
});

// ── notification-dispatch ────────────────────────────────────────────

executorRegistry.register('notification-dispatch', async (payload) => {
    const { runNotificationDispatch } = await import('./notification-dispatch');
    const { result } = await runNotificationDispatch({
        tenantId: payload.tenantId,
        categories: payload.categories,
        windows: payload.windows,
    });
    return result;
});

// ── sync-pull ────────────────────────────────────────────────────────

executorRegistry.register('sync-pull', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runSyncPull } = await import('./sync-pull');
    await runSyncPull(payload);
    return makeResult('sync-pull', startedAt, startMs, 1, 1, 0, {
        provider: payload.mappingKey.provider,
        remoteEntityType: payload.mappingKey.remoteEntityType,
    });
});

// ── compliance-snapshot ──────────────────────────────────────────────

executorRegistry.register('compliance-snapshot', async (payload) => {
    const { runSnapshotJob } = await import('./snapshot');
    const { result } = await runSnapshotJob({
        tenantId: payload.tenantId,
        date: payload.date ? new Date(payload.date) : undefined,
    });
    return result;
});

// ── sla-monitor (Automation Epic 5) ──────────────────────────────────

executorRegistry.register('sla-monitor', async (payload) => {
    const { runSlaMonitorJob } = await import('./sla-monitor');
    const { result } = await runSlaMonitorJob({ tenantId: payload.tenantId });
    return result;
});

// ── agent-run-reaper (Agentic — ASI08 failure isolation) ─────────────
//
// Settles agentic workflow runs left RUNNING by an executor that died. The
// sweep is cross-tenant; `payload.tenantId` narrows it to one tenant for an
// operator re-run after an incident.

executorRegistry.register('agent-run-reaper', async (payload) => {
    const { runAgentRunReaperJob } = await import('./agent-run-reaper');
    const { result } = await runAgentRunReaperJob({ tenantId: payload.tenantId });
    return result;
});

// ── a2a-push-delivery (#6123) ────────────────────────────────────────
//
// Sends the A2A push notifications the run-status trigger queued. Cross-tenant;
// `payload.tenantId` narrows it for an operator re-run.

executorRegistry.register('a2a-push-delivery', async (payload) => {
    const { runA2aPushDeliveryJob } = await import('./a2a-push-delivery');
    const { result } = await runA2aPushDeliveryJob({ tenantId: payload.tenantId });
    return result;
});

// ── agent-365-telemetry-export (#6338) ───────────────────────────────
//
// Sends the agent runs the settle trigger queued to Microsoft Agent 365
// observability. Cross-tenant; `payload.tenantId` narrows it for a re-run.

executorRegistry.register('agent-365-telemetry-export', async (payload) => {
    const { runAgent365TelemetryExportJob } = await import('./agent-365-telemetry-export');
    const { result } = await runAgent365TelemetryExportJob({ tenantId: payload.tenantId });
    return result;
});

// ── agent-365-message-reply (#6341) ──────────────────────────────────
//
// Sends the replies the message triggers queued to Teams and Outlook, or holds
// them while replies are switched off. Cross-tenant; `payload.tenantId`
// narrows it for a re-run.

executorRegistry.register('agent-365-message-reply', async (payload) => {
    const { runAgent365MessageReplyJob } = await import('./agent-365-message-reply');
    const { result } = await runAgent365MessageReplyJob({ tenantId: payload.tenantId });
    return result;
});

// ── module-weekly-numbers (Islestone module 9.1) ────────────────────
//
// Deployment-wide by its nature: one set of numbers over every workspace that holds the
// module, read for each as its system user. So it is Platform's and named for no module's
// prefix, whose jobs run for one workspace each. It returns numbers and no workspace.

executorRegistry.register('module-weekly-numbers', async () => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { listWorkspacesHoldingModule } = await import('@/lib/server/module-grants.server');
    const { runPmWeeklyNumbers } = await import('@/lib/modules/pm/jobs');
    const { tenantIds, truncated } = await listWorkspacesHoldingModule('PM');
    const r = await runPmWeeklyNumbers({ tenantIds });
    return makeResult('module-weekly-numbers', startedAt, startMs, tenantIds.length, r.workspaces, r.failed, { week: r.week, truncated, ...r.numbers });
});

// ── module-agent-run-results (Islestone module 6.3c) ─────────────────
//
// Hands the results of the agents' runs modules asked for to those modules.
// Cross-tenant; `payload.tenantId` narrows it for a re-run.

executorRegistry.register('module-agent-run-results', async (payload) => {
    const { runModuleAgentRunResultsJob } = await import('./module-agent-run-results');
    const { result } = await runModuleAgentRunResultsJob({ tenantId: payload.tenantId });
    return result;
});

// ── rule-chain-dispatch (Automation Epic 7) ──────────────────────────

executorRegistry.register('rule-chain-dispatch', async (payload) => {
    const { runRuleChainDispatch } = await import('./rule-chain-dispatch');
    // Tenant scope: payload.tenantId flows through to the chain dispatcher,
    // which scopes every query by it (and the chained execution rows).
    const { result } = await runRuleChainDispatch({ ...payload, tenantId: payload.tenantId });
    return result;
});

// ── agent-invoke-dispatch (#3471) ────────────────────────────────────
// An automation rule invoking a registered agent. Enqueued by the
// `INVOKE_AGENT` action; the run itself starts HERE, on the worker that
// already has the shutdown drain, because a run may outlive any request.
executorRegistry.register('agent-invoke-dispatch', async (payload) => {
    const { runAgentInvokeDispatch } = await import('./agent-invoke-dispatch');
    // Tenant scope: payload.tenantId scopes the agent lookup, both runtime
    // stops and the run row the dispatcher creates.
    const { result } = await runAgentInvokeDispatch({ ...payload, tenantId: payload.tenantId });
    return result;
});

// ── subflow-dispatch (Visual Rule Editor VR-7) ───────────────────────

executorRegistry.register('subflow-dispatch', async (payload) => {
    const { runSubflowDispatch } = await import('./subflow-dispatcher');
    // Tenant scope: payload.tenantId scopes the entry-rule lookup + the child
    // execution rows.
    const { result } = await runSubflowDispatch({ ...payload, tenantId: payload.tenantId });
    return result;
});

// ── schedule-trigger-sweep (PR-E) ────────────────────────────────────
// Global sweep — scans every tenant's SCHEDULE rules and enqueues a
// per-(rule, entity) targeted dispatch (each scoped to the rule's tenantId
// inside runScheduleTriggerSweep + the dispatch it enqueues).
executorRegistry.register('schedule-trigger-sweep', async () => {
    const { runScheduleTriggerSweep } = await import('./schedule-trigger-sweep');
    const { result } = await runScheduleTriggerSweep(new Date());
    return result;
});

// ── compliance-digest ────────────────────────────────────────────────

executorRegistry.register('compliance-digest', async (payload) => {
    const { runComplianceDigest } = await import('./compliance-digest');
    const { result } = await runComplianceDigest({
        tenantId: payload.tenantId,
        recipientOverrides: payload.recipientOverrides,
        trendDays: payload.trendDays,
    });
    return result;
});

// ── key-rotation (Epic B.3) ──────────────────────────────────────────

executorRegistry.register('key-rotation', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runKeyRotation } = await import('./key-rotation');
    const r = await runKeyRotation({
        tenantId: payload.tenantId,
        initiatedByUserId: payload.initiatedByUserId,
        apiKeyId: payload.apiKeyId,
        requestId: payload.requestId,
    });
    return makeResult(
        'key-rotation',
        startedAt,
        startMs,
        r.totalScanned,
        r.totalRewritten,
        0,
        {
            tenantId: r.tenantId,
            dekRewrapped: r.dekRewrapped,
            dekRewrapError: r.dekRewrapError,
            perField: r.perField,
            totalErrors: r.totalErrors,
            jobRunId: r.jobRunId,
        },
        // A sweep with errors — a DEK that failed to re-wrap, a row that
        // failed to re-encrypt — is a FAILED job, so BullMQ retries it and
        // the job history stops reading green while the tenant still
        // depends on the previous KEK (#5299). The sweep is idempotent, so
        // a retry is safe.
        keyRotationOutcome(r.totalErrors, r.dekRewrapped, r.dekRewrapError),
    );
});

// ── tenant-dek-rotation (Epic F.2 follow-up) ────────────────────────

executorRegistry.register('tenant-dek-rotation', async (payload, ctx) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runTenantDekRotation } = await import('./tenant-dek-rotation');
    const r = await runTenantDekRotation({
        tenantId: payload.tenantId,
        initiatedByUserId: payload.initiatedByUserId,
        requestId: payload.requestId,
        batchSize: payload.batchSize,
        // GAP-22: forward the worker's progress callback so the GET
        // /admin/tenant-dek-rotation status endpoint sees live
        // counters mid-rotation, not just empty progress until the
        // job completes.
        onProgress: ctx?.updateProgress,
    });
    return makeResult(
        'tenant-dek-rotation',
        startedAt,
        startMs,
        r.totalScanned,
        r.totalRewritten,
        r.totalSkipped,
        {
            tenantId: r.tenantId,
            previousEncryptedDekCleared: r.previousEncryptedDekCleared,
            previousDekHeldUntil: r.previousDekHeldUntil,
            perField: r.perField,
            totalErrors: r.totalErrors,
            jobRunId: r.jobRunId,
        },
        // Errors leave previousEncryptedDek set, which blocks every later
        // rotation; that is a failed job, retried, not a green one (#5299).
        r.totalErrors > 0
            ? {
                  status: 'ERROR',
                  errorMessage: `tenant-dek-rotation: ${r.totalErrors} row(s) not re-encrypted; previous DEK kept`,
              }
            : { status: 'PASSED' },
    );
});

// ── automation-event-dispatch ────────────────────────────────────────
//
// One job invocation per domain event. Loads matching rules, evaluates
// filters, claims an AutomationExecution row per match, advances to
// SUCCEEDED/FAILED. See `automation-event-dispatch.ts` for the full
// flow + scope boundaries.

// ONE run per job, so the scanned/actioned/skipped triple reads oddly by
// design: 1 scanned, and either 1 actioned (the run executed) or 1 skipped
// (it was already settled, its definition is gone, or its principal lost
// access). The alternative — reporting 0/0/0 — would make a refusal
// indistinguishable from a job that did nothing at all.
// ── managed-agents-provision-in-force (#5964) ────────────────────
//
// One run per trigger (the switch turned on, the engine chosen): provisions
// each agent profile's version in force,
// through the approval's own usecase. ERROR when any version failed, so the
// job history does not read green over a version a run would refuse.
executorRegistry.register('managed-agents-provision-in-force', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runManagedAgentsProvisionInForce } = await import('./managed-agents-provision-in-force');
    const { tenantId, requestedByUserId, trigger, requestId } = payload;
    const forwarded: NamesEveryField<JobPayload<'managed-agents-provision-in-force'>> = {
        tenantId,
        requestedByUserId,
        trigger,
        requestId,
    };
    const r = await runManagedAgentsProvisionInForce(forwarded);
    return makeResult(
        'managed-agents-provision-in-force',
        startedAt,
        startMs,
        r.versions,
        r.created + r.alreadyProvisioned,
        r.failed.length,
        { tenantId, status: r.outcome, created: r.created, alreadyProvisioned: r.alreadyProvisioned, failed: r.failed },
        r.failed.length > 0
            ? {
                  status: 'ERROR',
                  errorMessage: `managed-agents-provision-in-force: ${r.failed.length} version(s) not provisioned`,
              }
            : { status: 'PASSED' },
    );
});

executorRegistry.register('agent-run-execute', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runAgentRunExecute } = await import('./agent-run-execute');
    // Both ids named HERE rather than forwarding an opaque payload. The
    // tenant-isolation guards read the executor body for exactly this, and
    // they are right to: a dispatch site that never mentions the tenant is
    // how a job comes to act across tenants without any single line looking
    // wrong.
    //
    // `clockBase` is named for the same reason (#5534): a person's resume puts
    // its clock base in the payload, and an executor that kept naming two
    // fields would silently measure every resumed segment from the run's start.
    // `NamesEveryField` makes leaving it out a compile error.
    // `segment` likewise (#5854 item 3): without it a retry of a Flue or
    // Managed Agents segment cannot tell itself from a first attempt, and
    // `pausedAt` (#5854, 2026-11-25): without it a person's
    // resume of a paused Managed Agents run starts a new session.
    const { tenantId, runId, clockBase, segment, pausedAt } = payload;
    const forwarded: NamesEveryField<JobPayload<'agent-run-execute'>> = { tenantId, runId, clockBase, segment, pausedAt };
    const r = await runAgentRunExecute(forwarded);
    const ran = r.wait || r.skipped ? 0 : 1;
    const result = makeResult(
        'agent-run-execute',
        startedAt,
        startMs,
        1,
        ran,
        1 - ran,
        { tenantId, runId, ...(r.wait ? { reason: 'NO_PLACE' } : r.skipped ? { reason: r.skipped } : { status: r.status }) },
    );
    // No place was free (launch gate H7): nothing ran, and its clock goes back with it.
    return r.wait ? { ...result, putBackMs: r.wait.ms, putBackWith: { clockBase: r.wait.clockBase } } : result;
});

executorRegistry.register('automation-event-dispatch', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runAutomationEventDispatch } = await import(
        './automation-event-dispatch'
    );
    const r = await runAutomationEventDispatch(payload);
    return makeResult(
        'automation-event-dispatch',
        startedAt,
        startMs,
        r.rulesConsidered,
        r.executionsCreated,
        r.executionsSkippedDuplicate + r.executionsSkippedFilter,
        {
            tenantId: r.tenantId,
            event: r.event,
            rulesMatched: r.rulesMatched,
            executionsFailed: r.executionsFailed,
            jobRunId: r.jobRunId,
        }
    );
});

// ── control-test-scheduler + control-test-runner (Epic G-2) ──────────
//
// Scheduler claims due ControlTestPlan rows and enqueues per-plan
// runner jobs (deduplicated by `ctr:{planId}:{scheduledForIso}`).
// The runner materializes each into a ControlTestRun + auto-evidence
// + (on automated FAIL) a Finding linked to the control via the
// FindingEvidence → Evidence → controlId chain.

executorRegistry.register('control-test-scheduler', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runControlTestScheduler } = await import('./control-test-scheduler');
    const r = await runControlTestScheduler({
        tenantId: payload.tenantId,
        now: payload.nowIso ? new Date(payload.nowIso) : undefined,
        dryRun: payload.dryRun,
    });
    return makeResult(
        'control-test-scheduler',
        startedAt,
        startMs,
        r.totalDue,
        r.enqueued,
        r.skippedClaimRace +
            r.skippedInvalidSchedule +
            r.bootstrapped,
        {
            bootstrapped: r.bootstrapped,
            enqueued: r.enqueued,
            skippedClaimRace: r.skippedClaimRace,
            skippedInvalidSchedule: r.skippedInvalidSchedule,
            enqueueFailures: r.enqueueFailures,
            dryRun: r.dryRun,
            jobRunId: r.jobRunId,
        },
    );
});

executorRegistry.register('control-test-runner', async (payload) => {
    // tenantId scoping happens one frame down in `runControlTestRunner`:
    // it loads the plan via
    //   prisma.controlTestPlan.findFirst({ where: { id, tenantId: payload.tenantId } })
    // and every subsequent write goes through `runInTenantContext`
    // bound to that same tenantId. Referencing `payload.tenantId`
    // here documents the contract for the scope-audit ratchet.
    const { controlTestRunnerExecutor } = await import('./control-test-runner');
    return controlTestRunnerExecutor(payload);
});

/** What a ZIP import's run was: how it ended, and when to ask again when it only waits. */
function archiveImportResult(name: 'evidence-import' | 'nis2-external-unpack', startedAt: string, startMs: number, r: ArchiveImportRun): JobRunResult {
    const result = makeResult(
        name, startedAt, startMs, r.entries, r.imported, r.leftOut, { ...r, status: r.outcome },
        r.outcome === 'FAILED' ? { status: 'ERROR', errorMessage: `${name}: ${r.failureCode}`, noRetry: true } : undefined,
    );
    return r.waitMs === undefined ? result : { ...result, putBackMs: r.waitMs };
}

// evidence-import (Epic 43.3): one ZIP unpacked into evidence, a file at a
// time. On demand, enqueued once the archive is stored. How it stands is on the
// import's row, which its page reads. A refusal is recorded there and is an
// ERROR no retry would change; a fault throws, and the queue tries again. One
// whose turn has not come, or is over, goes back to the queue.
executorRegistry.register('evidence-import', async (payload, ctx) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runEvidenceImport } = await import('./evidence-import');
    // The payload whole: one queued by an earlier version names its archive instead of an import.
    return archiveImportResult('evidence-import', startedAt, startMs, await runEvidenceImport({ ...payload, tenantId: payload.tenantId }, ctx?.neverRanBefore));
});

// SP-3 — SharePoint delta sync (one connection).
executorRegistry.register('sharepoint-delta-sync', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runSharePointDeltaSyncJob } = await import('./sharepoint-delta-sync');
    const r = await runSharePointDeltaSyncJob(payload);
    return makeResult('sharepoint-delta-sync', startedAt, startMs, r.drivesSynced, r.reimported, r.staled, {
        tenantId: payload.tenantId,
        connectionId: payload.connectionId,
        reimported: r.reimported,
        staled: r.staled,
        tooLarge: r.tooLarge,
    });
});

// SP-3 — daily fan-out across all enabled SharePoint connections.
executorRegistry.register('sharepoint-delta-sync-dispatch', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runSharePointDeltaSyncDispatch } = await import('./sharepoint-delta-sync');
    const r = await runSharePointDeltaSyncDispatch(payload);
    // A connection with no member able to run its sync is not queued, and is
    // reported here with its named reason (`DELTA_SYNC_UNROUTABLE`, #4362).
    return makeResult('sharepoint-delta-sync-dispatch', startedAt, startMs, r.connections, r.dispatched, r.unroutable.length, {
        connections: r.connections,
        dispatched: r.dispatched,
        unroutable: r.unroutable,
    });
});

// SP-4 — pull a changed policy from SharePoint (webhook-enqueued).
executorRegistry.register('sharepoint-policy-pull', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runSharePointPolicyPull } = await import('./sharepoint-policy-jobs');
    const r = await runSharePointPolicyPull(payload);
    return makeResult('sharepoint-policy-pull', startedAt, startMs, 1, r.pulled ? 1 : 0, r.pulled ? 0 : 1, {
        tenantId: payload.tenantId,
        policyId: payload.policyId,
        pulled: r.pulled,
        // Which refusal it was: an empty tenant, an unlinked policy, or members
        // none of whom may pull (#4388). One shape per cause, not one for all.
        reason: 'reason' in r ? r.reason : undefined,
    });
});

// SP-4 — daily renewal of all active policy Graph subscriptions.
executorRegistry.register('sharepoint-subscription-renew', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runSharePointSubscriptionRenew } = await import('./sharepoint-policy-jobs');
    const r = await runSharePointSubscriptionRenew(payload);
    return makeResult('sharepoint-subscription-renew', startedAt, startMs, r.subscriptions, r.renewed, 0, {
        subscriptions: r.subscriptions,
        renewed: r.renewed,
    });
});

// RQ-10 — daily cross-tenant scheduled-report delivery.
executorRegistry.register('report-delivery', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runReportDelivery } = await import('./report-delivery-jobs');
    const r = await runReportDelivery(payload);
    return makeResult('report-delivery', startedAt, startMs, r.due, r.generated, r.failed, {
        due: r.due, generated: r.generated, delivered: r.delivered, pushed: r.pushed, failed: r.failed,
    }, fanOutOutcome('report-delivery', r.failed, 'scheduled report(s) failed to generate or deliver'));
});

// RQ-2 — daily cross-tenant risk-appetite breach monitor.
executorRegistry.register('risk-appetite-monitor', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runRiskAppetiteMonitor } = await import('./risk-appetite-jobs');
    const r = await runRiskAppetiteMonitor(payload);
    // A tenant this job could not act in used to be a hardcoded ZERO here, so a
    // workspace that had silently stopped being monitored scored as a clean run
    // (#4388). It is now COUNTED — as `itemsSkipped` and `details.unroutable` —
    // but it does not fail the job (#5307 corrected this comment, which said
    // it did): an unroutable tenant is a standing configuration state, reported
    // with its count the way `sharepoint-delta-sync-dispatch` reports its
    // unroutable connections, not a fault a retry or a red run would fix.
    return makeResult('risk-appetite-monitor', startedAt, startMs, r.scanned, r.newBreaches, r.unroutable, {
        tenants: r.tenants,
        scanned: r.scanned,
        unroutable: r.unroutable,
        newBreaches: r.newBreaches,
        resolved: r.resolved,
    });
});

// RQ-9 — daily cross-tenant risk + portfolio snapshot.
executorRegistry.register('risk-snapshot', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runRiskSnapshot } = await import('./risk-snapshot-jobs');
    const r = await runRiskSnapshot(payload);
    return makeResult('risk-snapshot', startedAt, startMs, r.scanned, r.riskSnapshots, 0, {
        tenants: r.tenants,
        scanned: r.scanned,
        riskSnapshots: r.riskSnapshots,
        pruned: r.pruned,
    });
});

// Business-KPI — 5-min cross-tenant DAU/MAU aggregation → gauge snapshot.
executorRegistry.register('dau-mau-aggregator', async () => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runDauMauAggregation } = await import('./dau-mau-aggregator');
    const r = await runDauMauAggregation();
    return makeResult('dau-mau-aggregator', startedAt, startMs, r.dailyTotal, r.monthlyTotal, 0, {
        daily: r.daily,
        monthly: r.monthly,
    });
});

// Business-KPI — daily cross-tenant onboarding-abandonment sweep.
executorRegistry.register('onboarding-abandonment-sweep', async () => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runOnboardingAbandonmentSweep } = await import('./onboarding-abandonment-sweep');
    const r = await runOnboardingAbandonmentSweep();
    return makeResult('onboarding-abandonment-sweep', startedAt, startMs, r.scanned, r.abandoned, 0, {
        byStep: r.byStep,
    });
});


// NIS2 Article 23 — hourly deadline clock: flip incident notification
// deadlines PENDING→DUE→OVERDUE and fire owner + admin alerts.
executorRegistry.register('incident-notification-deadlines', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { processIncidentNotificationDeadlines } = await import(
        './incident-notification-deadlines'
    );
    const { prisma } = await import('@/lib/prisma');
    const r = await processIncidentNotificationDeadlines(prisma, {
        tenantId: payload.tenantId,
    });
    return makeResult(
        'incident-notification-deadlines',
        startedAt,
        startMs,
        r.scanned,
        r.becameDue + r.becameOverdue,
        0,
        {
            becameDue: r.becameDue,
            becameOverdue: r.becameOverdue,
            notified: r.notified,
            capped: r.capped,
        },
    );
});

// ── compliance-posture-summary (+ dispatch) ──────────────────────────
//
// Dispatch is the daily cross-tenant fan-out; the per-tenant job scopes all
// reads + the cached-row upsert to payload.tenantId via runInTenantContext
// one frame down (buildPostureCronContext → runInTenantContext).

executorRegistry.register('compliance-posture-summary', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runCompliancePostureSummary } = await import('./compliance-posture-summary');
    const r = await runCompliancePostureSummary({ tenantId: payload.tenantId });
    return makeResult('compliance-posture-summary', startedAt, startMs, 1, r.generated ? 1 : 0, r.generated ? 0 : 1, {
        tenantId: r.tenantId,
        generated: r.generated,
        provider: r.provider,
        postureLabel: r.postureLabel,
        isFallback: r.isFallback,
        reason: 'reason' in r ? r.reason : undefined,
    });
});

executorRegistry.register('compliance-posture-summary-dispatch', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runCompliancePostureDispatch } = await import('./compliance-posture-summary');
    const r = await runCompliancePostureDispatch(payload);
    return makeResult('compliance-posture-summary-dispatch', startedAt, startMs, r.tenants, r.dispatched, 0, {
        tenants: r.tenants,
        dispatched: r.dispatched,
    });
});

// ── aws-posture-collect ──────────────────────────────────────────────

executorRegistry.register('aws-posture-collect', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runAwsPostureCollectJob } = await import('./aws-posture-collect');
    // Forward the tenant-scoped fields explicitly (the job scopes its reads +
    // writes to payload.tenantId via runInTenantContext one frame down).
    const r = await runAwsPostureCollectJob({ tenantId: payload.tenantId, connectionId: payload.connectionId });
    return makeResult('aws-posture-collect', startedAt, startMs, 1, r.evidenceCreated, 0, {
        executionId: r.executionId,
        status: r.status,
    }, { status: r.status, errorMessage: r.errorMessage, noRetry: r.noRetry });
});

// Step 2a — legacy-access-pull: pull one legacy access snapshot through a
// stored mapping. ON-DEMAND only: dispatched by the admin route, never
// scheduled. See ON_DEMAND_JOBS in tests/guardrails/runtime-wiring-coverage.
executorRegistry.register('legacy-access-pull', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runLegacyAccessPull } = await import('@/app-layer/usecases/legacy-access-pull');
    const r = await runLegacyAccessPull({
        tenantId: payload.tenantId,
        connectionId: payload.connectionId,
        triggeredBy: 'manual',
    });
    return makeResult('legacy-access-pull', startedAt, startMs, r.rowCount, r.rowCount, 0, {
        executionId: r.executionId,
        snapshotId: r.snapshotId,
        status: r.status,
        // The hash goes in the job details as well as the audit row: the audit
        // trail is the evidence, and this is what an operator reading
        // /admin/jobs sees without opening it.
        payloadHash: r.payloadHash,
        refusalReason: r.refusalReason,
        // #3325 — beside `status`, so an operator reading COMPLETE here also
        // reads whether the rows are known to be the whole application. UNKNOWN
        // for every pull today; nothing in the transport can observe it.
        populationCoverage: r.populationCoverage,
    }, {
        // JobOutcome's vocabulary, which is NOT the snapshot's. Mapped rather
        // than collapsed to ok/not-ok: a pull that found the lock held
        // (`SKIPPED`) and one that refused a torn read (`PARTIAL`) need
        // different responses, and `ERROR` for both would hide that.
        status:
            r.status === 'COMPLETE' ? 'PASSED'
                : r.status === 'PARTIAL' ? 'PARTIAL'
                    : r.status === 'SKIPPED_LOCKED' ? 'SKIPPED'
                        : 'NOT_APPLICABLE',
        errorMessage: r.refusalReason ?? undefined,
        // A refusal is a verdict, not a transient fault — see the attempts: 1
        // reasoning in JOB_DEFAULTS.
        noRetry: true,
    });
});

// Step 6c — legacy-reconcile: reconcile one snapshot against the HR roster.
// ON-DEMAND only: dispatched by the admin route, never scheduled. See
// ON_DEMAND_JOBS in tests/guardrails/runtime-wiring-coverage.
//
// A JOB rather than a request, for the reason the pull is: a run walks a whole
// snapshot against the whole roster and writes one resolution per account, and
// an HTTP timeout must not be what decides how much of a population was
// reconciled. The usecase builds its own system context — there is no
// signed-in person inside a worker, and the authorization is on the REQUEST
// path where one exists.
executorRegistry.register('legacy-reconcile', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runLegacyReconcileJob } = await import('@/app-layer/usecases/legacy-reconcile');
    const r = await runLegacyReconcileJob({
        tenantId: payload.tenantId,
        snapshotId: payload.snapshotId,
        triggeredBy: 'manual',
    });
    // `resolved` is the processed count and the whole population is the
    // denominator, so a refusal reports 0 of 0 rather than looking like a run
    // that found nothing to do.
    return makeResult('legacy-reconcile', startedAt, startMs, r.resolved, r.resolved, 0, {
        executionId: r.executionId,
        snapshotId: r.snapshotId,
        status: r.status,
        refusal: r.refusal,
        byOutcome: r.byOutcome,
    }, {
        // ═══ WHY THIS ARGUMENT EXISTS AT ALL (#3591) ═══
        //
        // It did not, and the omission was invisible: `makeResult` derives
        // `success` from the outcome it is given, so with none it answered
        // `true` for every refusal — `SNAPSHOT_NOT_FOUND`,
        // `SNAPSHOT_NOT_COMPLETE`, `EMPTY_SNAPSHOT` and `NO_FRESH_ROSTER`
        // alike. `recordJobMetrics` in this same file then counted a refused
        // run as a successful one.
        //
        // Found by the first production run of this job, which refused
        // `NO_FRESH_ROSTER`, wrote `IntegrationExecution: PARTIAL` with the
        // reason, and logged "job processed successfully" in the same breath.
        // Two surfaces disagreeing about one run.
        //
        // PARTIAL rather than a new status, because that is what
        // `runLegacyReconcile`'s own `refuse()` already writes on the
        // execution row — the correspondence between the two records is worth
        // more than inventing a third vocabulary for the same fact. And
        // deliberately not ERROR: a refusal is the gate working, not a fault,
        // and ERROR would page somebody for a correct outcome.
        status: r.status === 'RESOLVED' ? 'PASSED' : 'PARTIAL',
        errorMessage: r.refusal ?? undefined,
        // A refusal is a verdict, not a transient fault — the same reasoning
        // `legacy-access-pull` gives forty lines above, and it only starts
        // mattering now: while `success` was wrongly `true` the queue never
        // retried anyway, so this flag had nothing to prevent.
        noRetry: true,
    });
});

// #5317 — prepare a large AGENT campaign's reviewer packs. ON-DEMAND only:
// enqueued by `requestAgentReviewPacks` behind POST …/agent-packs, never
// scheduled. It runs as the person who asked, re-read now; a refusal throws,
// fails the job with its sentence (the page shows it) and is never retried.
executorRegistry.register('agent-recert-packs-prepare', async (payload, ctx) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runAgentRecertPackPreparation } = await import('./agent-recert-pack-preparation');
    const forwarded: NamesEveryField<JobPayload<'agent-recert-packs-prepare'>> = {
        tenantId: payload.tenantId,
        accessReviewId: payload.accessReviewId,
        requestedByUserId: payload.requestedByUserId,
        requestId: payload.requestId,
    };
    const r = await runAgentRecertPackPreparation(forwarded, async (progress) => {
        // Forwarded to the BullMQ progress channel, which the packs route
        // reads for the page's "preparing N of M".
        if (ctx?.updateProgress) await ctx.updateProgress(progress);
    });
    return makeResult('agent-recert-packs-prepare', startedAt, startMs, r.packs, r.packs, 0, {
        tenantId: payload.tenantId,
        accessReviewId: r.accessReviewId,
        packs: r.packs,
        narrowings: r.narrowings,
        runs: r.runIds.length,
    });
});

// PR-2 — identity-sync: sync one Okta / Google Workspace connection.
executorRegistry.register('identity-sync', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runIdentitySyncJob } = await import('./identity-sync');
    const r = await runIdentitySyncJob({ tenantId: payload.tenantId, connectionId: payload.connectionId });
    return makeResult('identity-sync', startedAt, startMs, r.upserted, r.upserted, r.deprovisioned, {
        executionId: r.executionId,
        status: r.status,
    }, { status: r.status, errorMessage: r.errorMessage, noRetry: r.noRetry });
});

// PR-2 — identity-sync-dispatch: fan out a sync per enabled identity connection.
executorRegistry.register('identity-sync-dispatch', async () => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runIdentitySyncDispatch } = await import('./identity-sync');
    const r = await runIdentitySyncDispatch();
    return makeResult('identity-sync-dispatch', startedAt, startMs, r.connections, r.dispatched, 0, {
        connections: r.connections,
    });
});

// identity-leaver-pass: one leaver pass for one (tenant, provider). The mode is
// the tenant's own identityLeaverMode, NOT a constant — at AUTOMATIC this writes
// to a real directory. It said "one DRY_RUN leaver pass" until #2187 raised the
// clamp and nothing came back here to correct it.
executorRegistry.register('identity-leaver-pass', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runIdentityLeaverPassJob } = await import('./identity-leaver');
    // Fields NAMED rather than the payload spread, for the reason the joiner
    // registration below states in full. `NamesEveryField` is what keeps that
    // discipline honest: it makes naming every DECLARED field mandatory while
    // leaving each VALUE as optional as the payload declares it, so a field
    // added to `IdentityLeaverPassPayload` breaks this line instead of being
    // dropped in silence.
    //
    // It was dropped in silence once. #2870 added `requestedByUserId` and
    // threaded it through the route and the job; this line kept naming two
    // fields. It type-checked — the field is optional — so every manual leaver
    // run reached the pass with no requester, fell to the system principal, and
    // recorded `triggeredBy: 'scheduled'` on a directory write a named admin
    // had asked for. The fix looked landed at both ends for as long as it was
    // inert in the middle.
    const leaverPayload: NamesEveryField<JobPayload<'identity-leaver-pass'>> = {
        tenantId: payload.tenantId,
        provider: payload.provider,
        requestedByUserId: payload.requestedByUserId,
    };
    const r = await runIdentityLeaverPassJob(leaverPayload);
    return makeResult(
        'identity-leaver-pass',
        startedAt,
        startMs,
        r.candidates,
        // "Actioned" is the number of accounts this pass resolved to DISABLED.
        // What that COST is depends on the tenant's own `identityLeaverMode`,
        // which travels beside it as `details.mode`: at DRY_RUN the number is
        // decisions recorded and nothing written to any directory, at AUTOMATIC
        // it is that many live accounts actually disabled.
        //
        // This comment said "which under the DRY_RUN clamp is always zero
        // writes" until now. That has been false since #2187 raised
        // LEAVER_MAX_MODE to AUTOMATIC on 2026-08-30 — and on 2026-09-12 the
        // clamp let through this product's first real directory disable, which
        // this very expression counted. It also contradicted the registration
        // comment fifteen lines above, which already says the mode is the
        // tenant's and not a constant. A number an operator reads off a job
        // result during an incident must never carry a stale promise that it
        // cannot have touched anything.
        //
        // Reporting candidates here instead would read as work performed.
        r.counts.DISABLED ?? 0,
        r.candidates - (r.counts.DISABLED ?? 0),
        // Every field `LEAVER_RESULT_DISPOSITION` marks 'details'. That map is
        // the declaration; this literal is the honouring of it, and
        // `leaver-result-fields-reach-the-row` fails if the two drift apart.
        //
        // Four of these were absent until #2895. `writeReadiness` is the one
        // that mattered most: #2604 computed a verdict on whether the resolved
        // connection could write at all, #2885 threaded it out of the pass, and
        // the row it exists to annotate never carried it — so the readiness
        // report an operator consults during an incident was, on every real
        // run, reconstructed from nothing. `detail` is a refusal's only
        // human-readable half, `terminatedWorkers` counts sessions actually
        // killed in a live directory, and `batchRefused` says why a batch
        // stopped. All four were computed, returned, and thrown away here.
        // Scrubbed for the reason spelled out on the joiner's call below: this
        // object is handed to BullMQ and retained in Redis, which is not the
        // access-controlled operator surface the unscrubbed return value exists
        // for. The KEYS are untouched — `LEAVER_RESULT_DISPOSITION` declares
        // which fields reach `details` and `leaver-result-fields-reach-the-row`
        // pins that they do, so only the values change here.
        {
            mode: r.mode,
            refusal: r.refusal,
            detail: r.detail ? redactDirectoryIdentifiers(r.detail, undefined) : r.detail,
            counts: r.counts,
            terminatedWorkers: r.terminatedWorkers,
            population: r.population,
            // #2881 f54. Beside `population` on purpose: the pair is readable
            // as a fraction, and "0 of 34 protected" is the state worth seeing.
            protectedInScope: r.protectedInScope,
            batchRefused: r.batchRefused,
            writeReadiness: r.writeReadiness,
        },
        {
            status: r.status,
            errorMessage: r.errorMessage
                ? redactDirectoryIdentifiers(r.errorMessage, undefined)
                : r.errorMessage,
        },
    );
});

// agent-kill-switch-drill: pull the switch for real and check the boundary
// refuses. Registered with the payload passed THROUGH (never `_payload`): an
// absent tenantId is the scheduled sweep, a present one drills that tenant, and
// dropping it would silently turn every targeted run into an all-tenant scan.
executorRegistry.register('agent-kill-switch-drill', async (payload) => {
    const { runAgentKillSwitchDrillJob } = await import('./agent-kill-switch-drill');
    // `tenantId` NAMED rather than the payload spread: absent is the scheduled
    // sweep, present drills that tenant, and a payload passed opaquely is how a
    // targeted run silently becomes an all-tenant scan.
    return runAgentKillSwitchDrillJob({ tenantId: payload.tenantId });
});

// agent-owner-orphan-pass (#3670): stop the agents whose owner has left. The
// payload is passed THROUGH with `tenantId` NAMED, for the drill's reason: an
// absent tenantId is the scheduled sweep, a present one runs that tenant, and a
// payload forwarded opaquely is how a targeted run becomes an all-tenant one.
// What each tenant's pass may do is its own `agentOrphanPassMode`.
executorRegistry.register('agent-owner-orphan-pass', async (payload) => {
    const { runAgentOwnerOrphanPassJob } = await import('./agent-owner-orphan-pass');
    return runAgentOwnerOrphanPassJob({ tenantId: payload.tenantId });
});

// agent-credential-hygiene (#3670): findings for weak agent credentials, and
// nothing else — no credential is written. `tenantId` named, as above.
executorRegistry.register('agent-credential-hygiene', async (payload) => {
    const { runAgentCredentialHygieneJob } = await import('./agent-credential-hygiene');
    return runAgentCredentialHygieneJob({ tenantId: payload.tenantId });
});

// agent-harness-estate-staleness (#3741): one finding per client estate whose
// last complete scan is older than the health rule allows, closed only when a
// complete scan arrives. Findings only. `tenantId` named, as above.
executorRegistry.register('agent-harness-estate-staleness', async (payload) => {
    const { runHarnessEstateStalenessJob } = await import('./agent-harness-estate-staleness');
    return runHarnessEstateStalenessJob({ tenantId: payload.tenantId });
});

// agent-signing-directory-check (Agent Pay 2.4): reads every recorded signing
// key directory once and records what it found. `tenantId` named, as above.
executorRegistry.register('agent-signing-directory-check', async (payload) => {
    const { runSigningDirectoryCheckJob } = await import('./agent-signing-directory-check');
    return runSigningDirectoryCheckJob({ tenantId: payload.tenantId });
});

// audit-pack-snapshot-encryption (#5455): encrypts the audit-pack snapshots
// written in plaintext before #5150, under each tenant's own DEK. Writes only
// plaintext rows, each in a batch that holds the tenant row against a DEK
// rotation. `tenantId` named, as above.
executorRegistry.register('audit-pack-snapshot-encryption', async (payload) => {
    const { runAuditPackSnapshotEncryptionJob } = await import('./audit-pack-snapshot-encryption');
    return runAuditPackSnapshotEncryptionJob({ tenantId: payload.tenantId });
});

// agent-fingerprint (Morpheus roadmap Phase 1): the nightly behaviour
// fingerprint. Off unless the operator's two keys admit the tenant; findings,
// and at threshold B a latch of the EXISTING breaker only with the third key.
executorRegistry.register('agent-fingerprint', async (payload) => {
    const { runAgentFingerprintJob } = await import('./agent-fingerprint');
    return runAgentFingerprintJob({ tenantId: payload.tenantId });
});

// knowledge-index (vector store Phase 2.1): one source row into the knowledge
// store. On demand — enqueued after a source's write commits — and worker
// only. Fields NAMED, for the reason `NamesEveryField` states. A run that could
// not do its work is an ERROR naming its outcome; only a transient embedding
// failure is left to BullMQ's retry, every other one is `noRetry` (a switch
// that is off, an unknown model and an oversized source do not change in 30 s).
executorRegistry.register('knowledge-index', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runKnowledgeIndexJob } = await import('./knowledge-index');
    const { isKnowledgeIndexSuccess, knowledgeIndexFailureMessage } = await import('@/lib/knowledge/index-outcome');
    const forwarded: NamesEveryField<JobPayload<'knowledge-index'>> = {
        tenantId: payload.tenantId,
        sourceModel: payload.sourceModel,
        sourceId: payload.sourceId,
        requestId: payload.requestId,
    };
    const r = await runKnowledgeIndexJob(forwarded);
    const ok = isKnowledgeIndexSuccess(r.outcome);
    return makeResult(
        'knowledge-index',
        startedAt,
        startMs,
        r.chunks,
        r.chunksWritten + r.chunksDeleted + r.embedded,
        Math.max(0, r.chunks - r.embedded),
        // `status` is the run's outcome, so the record carries the verdict the
        // eighth argument reports (tests/guards/a-refusal-is-not-a-success.test.ts).
        { ...r, status: r.outcome },
        ok
            ? undefined
            : {
                  status: 'ERROR',
                  errorMessage: knowledgeIndexFailureMessage(r),
                  // A transient embedding failure, and a parse the parsing
                  // service could not answer (down, timed out), are retried.
                  noRetry: !((r.outcome === 'EMBED_FAILED' || r.outcome === 'PARSE_FAILED' || r.outcome === 'SOURCE_UNREADABLE') && r.transient),
              },
    );
});

// notes-index: the changed notes of one workspace's vault, a few a run. On
// demand, and queued by itself while notes remain. A run that could not do its
// work is an ERROR naming its outcome and how many notes are not covered.
executorRegistry.register('notes-index', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runNotesIndexJob, isNotesIndexRetryable, isNotesIndexSuccess } = await import('./notes-index');
    const forwarded: NamesEveryField<JobPayload<'notes-index'>> = {
        tenantId: payload.tenantId,
        requestId: payload.requestId,
        walk: payload.walk,
    };
    const r = await runNotesIndexJob(forwarded);
    return makeResult(
        'notes-index',
        startedAt,
        startMs,
        r.read,
        r.indexed,
        r.read - r.indexed,
        { ...r, status: r.outcome },
        isNotesIndexSuccess(r.outcome)
            ? undefined
            : {
                  status: 'ERROR',
                  errorMessage: `notes-index: ${r.outcome} (${r.remaining} notes not covered)`,
                  noRetry: !isNotesIndexRetryable(r.outcome),
              },
    );
});

// nis2-external-extract (#6287): one file uploaded into an external NIS2
// assessment, read into text chunks. On demand — enqueued after the file's row
// commits — and worker only. Every ending but READY is an ERROR naming its
// state and reason, never retried: the reason is on the row, and the page
// offers to read the file again.
executorRegistry.register('nis2-external-extract', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runNis2ExternalExtractJob } = await import('./nis2-external-extract');
    const forwarded: NamesEveryField<JobPayload<'nis2-external-extract'>> = {
        tenantId: payload.tenantId,
        fileId: payload.fileId,
        requestId: payload.requestId,
    };
    const r = await runNis2ExternalExtractJob(forwarded);
    const ok = r.outcome === 'READY' || r.outcome === 'NOT_PENDING';
    return makeResult(
        'nis2-external-extract',
        startedAt,
        startMs,
        1,
        r.outcome === 'READY' ? 1 : 0,
        r.outcome === 'NOT_PENDING' ? 1 : 0,
        { ...r, status: r.outcome },
        ok
            ? undefined
            : {
                  status: 'ERROR',
                  errorMessage: `nis2-external-extract: ${r.outcome}${r.reason ? ` (${r.reason})` : ''}`,
                  noRetry: true,
              },
    );
});

// audit-dataset-import (Infleqt Audit 6b): one client file into an audit. On
// demand. One runs at a time in the whole deployment; the others are put back.
// How it ended is on the dataset's row, and no retry would change it.
executorRegistry.register('audit-dataset-import', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runAuditDatasetImportJob } = await import('./audit-dataset-import');
    const forwarded: NamesEveryField<JobPayload<'audit-dataset-import'>> = {
        tenantId: payload.tenantId,
        datasetId: payload.datasetId,
    };
    const r = await runAuditDatasetImportJob(forwarded);
    const result = makeResult(
        'audit-dataset-import',
        startedAt,
        startMs,
        1,
        r.status === 'COMPLETE' || r.status === 'REFUSED' ? 1 : 0,
        r.status === 'COMPLETE' || r.status === 'REFUSED' || r.status === 'FAILED' ? 0 : 1,
        { ...r, status: r.status },
        r.status === 'FAILED' ? { status: 'ERROR', errorMessage: `audit-dataset-import: ${r.code}`, noRetry: true } : undefined,
    );
    return r.status === 'WAITING' ? { ...result, putBackMs: r.waitMs } : result;
});

// audit-dataset-summarise (Infleqt Audit 6d): one imported dataset added up by
// item and by month. On demand, in the imports' own turn. How it ended is on the
// dataset's row; the sweep asks again for one that failed, three runs in all.
executorRegistry.register('audit-dataset-summarise', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runAuditDatasetSummariseJob } = await import('./audit-dataset-summarise');
    const forwarded: NamesEveryField<JobPayload<'audit-dataset-summarise'>> = {
        tenantId: payload.tenantId,
        datasetId: payload.datasetId,
    };
    const r = await runAuditDatasetSummariseJob(forwarded);
    const made = r.status === 'READY' || r.status === 'PARTIAL';
    const result = makeResult(
        'audit-dataset-summarise',
        startedAt,
        startMs,
        1,
        made ? 1 : 0,
        made || r.status === 'FAILED' ? 0 : 1,
        { ...r, status: r.status },
        r.status === 'FAILED' ? { status: 'ERROR', errorMessage: `audit-dataset-summarise: ${r.code}`, noRetry: true } : undefined,
    );
    return r.status === 'WAITING' ? { ...result, putBackMs: r.waitMs } : result;
});

// audit-dataset-sweep (Infleqt Audit 6b): imports whose job was lost, and
// summaries that were not made, are asked for again, and what ended imports left
// is cleared.
executorRegistry.register('audit-dataset-sweep', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runJob } = await import('@/lib/observability/job-runner');
    const { sweepDatasets } = await import('../services/audit-dataset-sweep');
    const r = await runJob('audit-dataset-sweep', () => sweepDatasets({ tenantId: payload.tenantId }));
    return makeResult('audit-dataset-sweep', startedAt, startMs, r.askedAgain + r.cleared + r.notCleared, r.askedAgain + r.cleared, r.notCleared, { ...r });
});

// stored-upload-finish: one file received in pieces, turned into its record. On
// demand, enqueued when the upload is sealed. A refusal is recorded on the
// upload with its reason and is an ERROR no retry would change; a fault throws,
// and the queue tries again. One whose turn has not come goes back to the queue.
executorRegistry.register('stored-upload-finish', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runStoredUploadFinishJob } = await import('./stored-upload-finish');
    const forwarded: NamesEveryField<JobPayload<'stored-upload-finish'>> = {
        tenantId: payload.tenantId,
        uploadId: payload.uploadId,
    };
    const r = await runStoredUploadFinishJob(forwarded);
    const result = makeResult(
        'stored-upload-finish',
        startedAt,
        startMs,
        1,
        r.outcome === 'DONE' ? 1 : 0,
        r.outcome === 'NOT_RECEIVED' || r.outcome === 'WAITING' ? 1 : 0,
        { ...r, status: r.outcome },
        r.outcome === 'FAILED'
            ? { status: 'ERROR', errorMessage: `stored-upload-finish: ${r.failureCode}`, noRetry: true }
            : undefined,
    );
    return r.waitMs === undefined ? result : { ...result, putBackMs: r.waitMs };
});

// nis2-external-unpack (#6294): one ZIP uploaded into an external NIS2
// assessment, opened and its documents taken in, by the engine and with the
// endings of `evidence-import`. The reason and every entry are on the archive's row.
executorRegistry.register('nis2-external-unpack', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runNis2ExternalUnpackJob } = await import('./nis2-external-unpack');
    const forwarded: NamesEveryField<JobPayload<'nis2-external-unpack'>> = { tenantId: payload.tenantId, archiveId: payload.archiveId };
    return archiveImportResult('nis2-external-unpack', startedAt, startMs, await runNis2ExternalUnpackJob(forwarded));
});

// nis2-external-evaluate (#6288): one evaluation run of an external NIS2
// assessment. On demand — enqueued after the run's row commits — and worker
// only. FAILED is an ERROR naming its reason, never retried: the reason is on
// the run, and the page offers to evaluate again. PARTIAL is a result, not an
// error: every question has an item, some saying why it was not assessed.
executorRegistry.register('nis2-external-evaluate', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runNis2ExternalEvaluateJob } = await import('./nis2-external-evaluate');
    const forwarded: NamesEveryField<JobPayload<'nis2-external-evaluate'>> = {
        tenantId: payload.tenantId,
        runId: payload.runId,
        requestId: payload.requestId,
    };
    const r = await runNis2ExternalEvaluateJob(forwarded);
    const ok = r.outcome !== 'FAILED';
    return makeResult(
        'nis2-external-evaluate',
        startedAt,
        startMs,
        r.items,
        r.outcome === 'FAILED' ? 0 : r.items,
        r.outcome === 'NOT_QUEUED' ? 1 : 0,
        { ...r, status: r.outcome },
        ok
            ? undefined
            : {
                  status: 'ERROR',
                  errorMessage: `nis2-external-evaluate: ${r.outcome}${r.reason ? ` (${r.reason})` : ''}`,
                  noRetry: true,
              },
    );
});

// agentic-evidence-emission: turn receipts + AI decision records into evidence
// attached to the agentic controls they discharge. Payload passed THROUGH, both
// fields NAMED: an absent tenantId is the scheduled sweep and an absent asOf is
// the current month, and a payload forwarded opaquely is how a targeted backfill
// silently becomes an all-tenant pass over the wrong period.
executorRegistry.register('agentic-evidence-emission', async (payload) => {
    const { runAgenticEvidenceEmissionJob } = await import('./agentic-evidence-emission');
    return runAgenticEvidenceEmissionJob({ tenantId: payload.tenantId, asOf: payload.asOf });
});

// integration-passport-sweep (#3672): build each external agent connection's
// passport, compare with the last one emitted, raise drift findings, emit the
// week's passports as Evidence. Both fields NAMED, for the reason the emission
// registration above gives: an absent tenantId is the scheduled sweep and an
// absent asOf is the current ISO week, and a payload forwarded opaquely is how a
// targeted re-run silently becomes an all-tenant pass over the wrong week.
executorRegistry.register('integration-passport-sweep', async (payload) => {
    const { runIntegrationPassportSweepJob } = await import('./integration-passport-sweep');
    return runIntegrationPassportSweepJob({ tenantId: payload.tenantId, asOf: payload.asOf });
});

// identity-joiner-pass: one joiner pass for one (tenant, provider).
//
// The mode is the tenant's own identityJoinerMode, and what it may reach is
// additionally held by JOINER_MAX_MODE — a source constant in
// `usecases/identity-joiner-pass.ts`, not a setting. Read the constant rather
// than this comment: the leaver's equivalent comment asserted a ceiling for four
// days after #2187 moved it, which is the failure mode a static sentence about a
// value in another file has.
//
// "Actioned" is `wouldCreate` — how many starters the pass says it WOULD
// provision. Nothing is created and nothing is sent to any directory: the pass
// opens no socket and resolves no writer.
executorRegistry.register('identity-joiner-pass', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runIdentityJoinerPassJob } = await import('./identity-joiner');
    // `NamesEveryField` for the reason the leaver registration above gives in
    // full: naming fields is right, and an optional field added to the payload
    // type is invisible to the compiler at a hand-named call site unless the
    // naming itself is made mandatory.
    const joinerPayload: NamesEveryField<JobPayload<'identity-joiner-pass'>> = {
        tenantId: payload.tenantId,
        provider: payload.provider,
        requestedByUserId: payload.requestedByUserId,
    };
    // `tenantId` and `provider` NAMED rather than the payload spread. A payload
    // forwarded opaquely is how a scoped job silently becomes an unscoped one,
    // and both fields are gates here: the tenant bounds every read, and the
    // provider bounds the link-freshness and collision reads.
    const r = await runIdentityJoinerPassJob(joinerPayload);
    return makeResult(
        'identity-joiner-pass',
        startedAt,
        startMs,
        r.starters,
        r.wouldCreate,
        r.starters - r.wouldCreate,
        // ═══ SCRUBBED ON THE WAY INTO THE JOB RESULT (#2877 f22) ═══
        //
        // `detail` and `errorMessage` are deliberately UNSCRUBBED coming out of
        // the usecase, and that is correct there: a DirectoryWriteError's reason
        // reaches an operator through a tenant-scoped, access-controlled surface
        // where naming the account is the whole point.
        // `identity-log-identifier-scrub` states the asymmetry and says it must
        // not be widened into banning it.
        //
        // THIS is not that surface. A job result is handed to BullMQ and kept in
        // Redis under `removeOnComplete: 500` / `removeOnFail: 1000`, so a
        // rolling window of joiner failures would sit there carrying UPNs and
        // DNs, in a store with none of the properties the asymmetry relies on.
        //
        // It costs the operator nothing, which is the part worth checking before
        // narrowing a documented surface: the manual-run route ENQUEUES and never
        // reads this return value, and the passes page reads the
        // `IntegrationExecution` row — which `safeRecordErroredPass` already
        // scrubs. The only consumers of this copy are Redis and metrics.
        {
            mode: r.mode,
            refusal: r.refusal,
            detail: redactDirectoryIdentifiers(r.detail, null),
            decisions: r.decisions,
            // What the pass CREATED, beside what it planned (#5317): at
            // AUTOMATIC the two differ, and the job result named only the plan.
            created: r.created,
        },
        {
            status: r.status,
            errorMessage: r.errorMessage
                ? redactDirectoryIdentifiers(r.errorMessage, null)
                : r.errorMessage,
        },
    );
});

// identity-joiner-dispatch: fan out a pass per (tenant, writable provider).
executorRegistry.register('identity-joiner-dispatch', async () => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runIdentityJoinerDispatch } = await import('./identity-joiner');
    const r = await runIdentityJoinerDispatch();
    return makeResult('identity-joiner-dispatch', startedAt, startMs, r.units, r.dispatched, 0, {
        units: r.units,
    });
});

// identity-leaver-dispatch: fan out a pass per (tenant, writable provider).
executorRegistry.register('identity-leaver-dispatch', async () => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runIdentityLeaverDispatch } = await import('./identity-leaver');
    const r = await runIdentityLeaverDispatch();
    return makeResult('identity-leaver-dispatch', startedAt, startMs, r.units, r.dispatched, 0, {
        units: r.units,
    });
});

// ── module-automation-sweep-dispatch ─────────────────────────────────
// Inflect Business P11.3a. Enqueues each module's automation sweep for every
// workspace with an enabled rule of that module. See
// ./module-automation-sweep-dispatch.
executorRegistry.register('module-automation-sweep-dispatch', async () => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runModuleAutomationSweepDispatch } = await import('./module-automation-sweep-dispatch');
    const r = await runModuleAutomationSweepDispatch();
    return makeResult('module-automation-sweep-dispatch', startedAt, startMs, r.targets, r.dispatched, r.failed, {
        targets: r.targets,
        byModule: r.byModule,
    });
});

// ── cloud-posture-collect-dispatch ───────────────────────────────────
// The fan-out the three *-posture-collect executors never had: they were
// registered here and enqueued by nothing, so the rolling-evidence collectors
// behind them were unreachable. See ./cloud-posture-collect-dispatch.
executorRegistry.register('cloud-posture-collect-dispatch', async () => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runCloudPostureCollectDispatch } = await import('./cloud-posture-collect-dispatch');
    const r = await runCloudPostureCollectDispatch();
    return makeResult('cloud-posture-collect-dispatch', startedAt, startMs, r.connections, r.dispatched, 0, {
        connections: r.connections,
        byProvider: r.byProvider,
    });
});

// PR-3 — azure-posture-collect: run one Azure connection's benchmark + collect evidence.
executorRegistry.register('azure-posture-collect', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runAzurePostureCollectJob } = await import('./cloud-posture-collect');
    const r = await runAzurePostureCollectJob({ tenantId: payload.tenantId, connectionId: payload.connectionId });
    return makeResult('azure-posture-collect', startedAt, startMs, 1, r.evidenceCreated, 0, { executionId: r.executionId, status: r.status }, { status: r.status, errorMessage: r.errorMessage, noRetry: r.noRetry });
});

// PR-3 — gcp-posture-collect: run one GCP connection's benchmark + collect evidence.
executorRegistry.register('gcp-posture-collect', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runGcpPostureCollectJob } = await import('./cloud-posture-collect');
    const r = await runGcpPostureCollectJob({ tenantId: payload.tenantId, connectionId: payload.connectionId });
    return makeResult('gcp-posture-collect', startedAt, startMs, 1, r.evidenceCreated, 0, { executionId: r.executionId, status: r.status }, { status: r.status, errorMessage: r.errorMessage, noRetry: r.noRetry });
});

// C-roadmap — calendar-push-dispatch: fan out a per-tenant push per tenant with
// a live user calendar connection.
//
// `async () =>` with NO parameter, deliberately: the tenant-isolation
// regression guard bans `async (_payload)` on a dispatcher outright, with no
// exemption list, because an unused payload parameter is how a cross-tenant job
// acquires a tenantId nobody notices.
executorRegistry.register('calendar-push-dispatch', async () => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runCalendarPushDispatch } = await import('./calendar-push');
    const r = await runCalendarPushDispatch({});
    return makeResult('calendar-push-dispatch', startedAt, startMs, r.tenants, r.dispatched, 0, { tenants: r.tenants, failed: r.failed });
});

// C-roadmap — calendar-push-tenant: one tenant's connected users. Arrives via
// enqueue(). Both enqueue() and the cron path now apply JOB_DEFAULTS.
executorRegistry.register('calendar-push-tenant', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runCalendarPushTenant } = await import('./calendar-push');
    const r = await runCalendarPushTenant({ tenantId: payload.tenantId });
    return makeResult('calendar-push-tenant', startedAt, startMs, r.connections, r.pushed, 0, { connections: r.connections });
});

// PR-4 — hris-sync: sync one BambooHR connection's roster.
executorRegistry.register('hris-sync', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runHrisSyncJob } = await import('./hris-sync');
    const r = await runHrisSyncJob({ tenantId: payload.tenantId, connectionId: payload.connectionId });
    return makeResult('hris-sync', startedAt, startMs, r.upserted, r.upserted, r.managersLinked, { executionId: r.executionId, status: r.status }, { status: r.status, errorMessage: r.errorMessage, noRetry: r.noRetry });
});

// PR-4 — hris-sync-dispatch: fan out a sync per enabled HRIS connection.
executorRegistry.register('hris-sync-dispatch', async () => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runHrisSyncDispatch } = await import('./hris-sync');
    const r = await runHrisSyncDispatch();
    return makeResult('hris-sync-dispatch', startedAt, startMs, r.connections, r.dispatched, 0, { connections: r.connections });
});

// ── external-write-dispatch ─────────────────────────────────────────
//
// #2861. Sends the external writes a human approved, and refuses the ones whose
// record changed underneath them. Every refusal settles the journal row with the
// reason on it and sends nothing. A dead worker here delays approved writes; it
// cannot send an unapproved one, because the approval and the rung check both
// happened before the row existed.
executorRegistry.register('external-write-dispatch', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runExternalWriteDispatchJob } = await import('./external-write-dispatch');
    const r = await runExternalWriteDispatchJob({ tenantId: payload.tenantId });
    return makeResult('external-write-dispatch', startedAt, startMs, r.scanned, r.applied, r.refused, {
        failedTenantPasses: r.failedTenantPasses,
        tenants: r.tenants,
        indeterminate: r.indeterminate,
        // `accepted` was missing here, which made the whole ACCEPTED population
        // invisible in this job's telemetry: a pass that accepted twelve
        // requests reported scanned=12, applied=0 and nothing else, reading as
        // a pass that did nothing. The reconcile counts (#3334) are reported
        // for the same reason — a promotion nobody can count is a control
        // nobody can show is running.
        accepted: r.accepted,
        reconcileScanned: r.reconcile.scanned,
        promoted: r.reconcile.promoted,
        reconcileNotYet: r.reconcile.notYet,
        reconcileUnreadable: r.reconcile.unreadable,
        reconcileUnverifiable: r.reconcile.unverifiable,
    }, fanOutOutcome('external-write-dispatch', r.failedTenantPasses, 'tenant pass(es) threw'));
});

// ── agent-proposal-expiry ───────────────────────────────────────────
//
// OWASP ASI09. Bounds the propose-not-commit review queue: a proposal past its
// window moves to the terminal EXPIRED status. Nothing is deleted — the row is
// the record of something no human agreed to. The refusal to APPROVE past the
// deadline lives in the usecase and reads the clock, so this job's failure
// costs tidiness, not safety.
//
// The same daily look at the proposals then counts, for each module's skill, how many
// of them people refused, and pauses a poor one (`usecases/module-skill-brake.ts`).
// Neither half waits on the other's success.
executorRegistry.register('agent-proposal-expiry', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runAgentProposalExpiry } = await import('./agent-proposal-expiry');
    const { pausePoorModuleSkills } = await import('@/app-layer/usecases/module-skill-brake');
    const { prisma } = await import('@/lib/prisma');
    let skills = { workspaces: 0, paused: 0, failed: 0 };
    const r = await runAgentProposalExpiry(prisma, { tenantId: payload.tenantId }).finally(async () => {
        skills = await pausePoorModuleSkills({ tenantId: payload.tenantId });
    });
    return makeResult('agent-proposal-expiry', startedAt, startMs, r.scanned, r.expired, r.raced, {
        backfilled: r.backfilled,
        raced: r.raced,
        skillWorkspaces: skills.workspaces,
        skillsPaused: skills.paused,
    }, fanOutOutcome('agent-proposal-expiry', skills.failed, 'workspace(s) whose skills could not be counted'));
});

// ── agent-proposal-sample-audit ─────────────────────────────────────
//
// OWASP ASI09. Draws a keyed random sample of already-APPROVED proposals and
// opens a retrospective review on each, so the disagreement rate — the only
// measure of whether the human gate is doing anything — is computable.
executorRegistry.register('agent-proposal-sample-audit', async (payload) => {
    const startedAt = new Date().toISOString();
    const startMs = performance.now();
    const { runAgentProposalSampleAudit } = await import('./agent-proposal-sample-audit');
    const { prisma } = await import('@/lib/prisma');
    const r = await runAgentProposalSampleAudit(prisma, { tenantId: payload.tenantId });
    return makeResult(
        'agent-proposal-sample-audit',
        startedAt,
        startMs,
        r.candidates,
        r.opened,
        0,
        { tenants: r.tenants },
    );
});

// ── audit-narrative-dispatch ────────────────────────────────────────
//
// #3749. Start one audit-narrative run per tenant, for the period of its
// oldest un-narrated workpaper, as the auditor agent that wrote it, under its
// owner's permissions. `tenantId` NAMED — an absent one is the scheduled
// system-wide sweep.
executorRegistry.register('audit-narrative-dispatch', async (payload) => {
    const { runAuditNarrativeDispatchJob } = await import('./audit-narrative-dispatch');
    return runAuditNarrativeDispatchJob({ tenantId: payload.tenantId });
});

// ── audit-workpaper-sample-review ───────────────────────────────────
//
// #3677, step 3d. Internal audit samples the auditor agent's workpapers: draw
// at the tenant's rate, assign each to a third-line member who does not own the
// auditor, re-draw what nobody can answer, raise any dissent proposal a failed
// answer left behind. `tenantId` NAMED, never forwarded opaquely — an absent
// one is the scheduled system-wide sweep.
executorRegistry.register('audit-workpaper-sample-review', async (payload) => {
    const { runAuditWorkpaperSampleReviewJob } = await import('./audit-workpaper-sample-review');
    return runAuditWorkpaperSampleReviewJob({ tenantId: payload.tenantId });
});
