/**
 * Job Types — Typed Payload Contracts
 *
 * Every async job in the system is defined here with a unique name,
 * a serialization-safe payload interface, and default queue options.
 *
 * Rules:
 *   1. Job names are string literals (no enums — easier to grep/trace)
 *   2. Payloads MUST be JSON-serializable (no Date objects, no functions, no classes)
 *   3. Each job name maps to exactly one payload type via JobPayloadMap
 *   4. Add new jobs by extending JobPayloadMap + registering a processor
 *
 * TENANT ISOLATION (CRITICAL):
 *   5. Every tenant-scoped payload MUST include `tenantId?: string`
 *   6. Executors MUST pass payload.tenantId to the service layer
 *   7. Services MUST apply tenantId to ALL Prisma where clauses
 *   8. NEVER use `_payload` (unused parameter) in executors — this silently
 *      drops tenantId and causes all-tenant scans
 *   9. Regression tests in `tests/unit/job-tenant-isolation-regression.test.ts`
 *      enforce these rules automatically
 *
 * @module app-layer/jobs/types
 */

import type { GrantedModuleId, ModuleJobRefusal } from '@/lib/modules/gate';
import type { ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';
import type { CrmInvoiceIssued } from '@/lib/modules/crm/contract/invoice-issued';

// ─── Unified Job Run Result ───

/**
 * Universal result contract returned by every scheduled job executor.
 * Provides a consistent shape for observability, logging, and
 * downstream consumers (dashboards, audit logs, alerting).
 *
 * All fields are JSON-serializable.
 */
export interface JobRunResult {
    /** The job name that produced this result */
    jobName: string;
    /** Unique identifier for this particular execution */
    jobRunId: string;
    /** Whether the job completed without throwing */
    success: boolean;
    /** ISO timestamp of when execution started */
    startedAt: string;
    /** ISO timestamp of when execution finished */
    completedAt: string;
    /** Execution duration in milliseconds */
    durationMs: number;
    /** Number of items scanned/inspected during the run */
    itemsScanned: number;
    /** Number of items that triggered an action (e.g. notified, archived, purged) */
    itemsActioned: number;
    /** Number of items skipped (duplicate, already processed, etc.) */
    itemsSkipped: number;
    /** Optional error message if success=false */
    errorMessage?: string;
    /**
     * Set when the job belongs to a module (`crm-…` / `erp-…`) and was NOT run
     * because the workspace its payload names does not hold that module when
     * the job came to run, or it named no workspace (Inflect Business P02.3).
     * The run is a success with nothing done: a module switched off pauses its
     * work, and retrying would only ask the same question again. (Work written
     * under newer module rules is not a pause: it fails and is retried, P02.3b.)
     */
    pausedFor?: { module: GrantedModuleId; reason: Exclude<ModuleJobRefusal, 'NEWER_POLICY'> };
    /**
     * Set when the job did nothing because its turn has not come: the worker
     * puts it back for this long (`put-back.ts`), and no attempt is spent.
     */
    putBackMs?: number;
    /** With `putBackMs`: the fields of the payload that change while it waits; an undefined one stays as it is. */
    putBackWith?: Readonly<Record<string, unknown>>;
    /**
     * Set when a failure must NOT be retried by the queue.
     *
     * The queue defaults to `attempts: 3` with 5s exponential backoff, which is
     * right for a transient fault and actively harmful for two cases:
     *
     *   - a REVOKED CREDENTIAL, where three retries are pure delay for every
     *     other tenant behind this job in the fan-out;
     *   - a RATE LIMIT, where retrying the whole sync three times inside ~35s
     *     is precisely what the remote just asked us not to do, and can turn a
     *     soft throttle into a hard block.
     *
     * The worker converts this into BullMQ's `UnrecoverableError`. The job
     * still FAILS and is still recorded — it simply is not re-run before the
     * next scheduled tick.
     */
    noRetry?: boolean;
    /** Optional structured details (job-specific payload) */
    details?: Record<string, unknown>;
}

// ─── Normalized Due Item Output ───

/**
 * Entity types that can have due/expiring items.
 * Used for downstream notification grouping.
 */
export type MonitoredEntityType =
    | 'CONTROL'
    | 'EVIDENCE'
    | 'POLICY'
    | 'VENDOR'
    | 'TASK'
    | 'RISK'
    | 'TEST_PLAN'
    // Epic G-7 — treatment-plan target dates + milestone due dates
    // both flow through the deadline monitor so the digest pipeline
    // groups them by owner alongside other deadlines.
    | 'TREATMENT_PLAN'
    | 'TREATMENT_MILESTONE'
    // Both used to be filed under a borrowed bucket ('CONTROL' for cycles,
    // 'TASK' for findings) on the belief that entityType was "informational
    // only". It is not: the digest template drives BOTH the visible type label
    // AND the link href from it, so those reminders arrived labelled as the
    // wrong entity and linked to the wrong list page.
    | 'AUDIT_CYCLE'
    | 'FINDING'
    // An evidence request's due date (#6040): one item per requester and per
    // person asked, each owned by that person.
    | 'AUDIT_EVIDENCE_REQUEST';

/**
 * Urgency classification for due items.
 *   OVERDUE  — already past its deadline
 *   URGENT   — within 7 days
 *   UPCOMING — within 30 days
 */
export type DueItemUrgency = 'OVERDUE' | 'URGENT' | 'UPCOMING';

/**
 * Normalized due/expiring item — the universal output of all monitors.
 *
 * Designed for downstream consumption:
 *   - Group by tenantId + ownerUserId → per-user digest
 *   - Group by entityType → summary dashboards
 *   - All fields are JSON-serializable
 */
export interface DueItem {
    /** Entity type being monitored */
    entityType: MonitoredEntityType;
    /** Database ID of the entity */
    entityId: string;
    /** Tenant that owns this entity */
    tenantId: string;
    /** Human-readable name/title */
    name: string;
    /** Specific reason this item is flagged */
    reason: string;
    /** Urgency classification */
    urgency: DueItemUrgency;
    /** The date that drives this due item (ISO string) */
    dueDate: string;
    /** Days remaining (negative = overdue) */
    daysRemaining: number;
    /** Owner user ID (for notification routing), if known */
    ownerUserId?: string;
}

// ─── Job Payload Definitions ───

/** Health check / smoke test job */
export interface HealthCheckPayload {
    /** ISO timestamp of when the job was enqueued */
    enqueuedAt: string;
    /** Optional message for testing */
    message?: string;
}

/** Automation runner — executes scheduled control checks */
export interface AutomationRunnerPayload {
    tenantId?: string;
    dryRun?: boolean;
    /**
     * A verified provider delivery (webhook): run the workspace's checks with
     * these automation keys now, due or not. Needs `tenantId`.
     */
    delivery?: { eventId: string; automationKeys: string[] };
}

/** Daily evidence expiry — sweeps and notifies */
export interface DailyEvidenceExpiryPayload {
    tenantId?: string;
    skipOutbox?: boolean;
}

/** Data lifecycle — retention sweep and purge */
export interface DataLifecyclePayload {
    tenantId?: string;
    dryRun?: boolean;
}

/** Policy review reminder */
export interface AccessReviewReminderPayload {
    /** Optional: scope the scan to a single tenant. Omit for the
     *  system-wide nightly scan. */
    tenantId?: string;
}

/** NIS2 Article 23 deadline-clock job — flips PENDING→DUE→OVERDUE and
 *  fires notifications. Runs frequently (hourly) because a 24h deadline
 *  needs sub-day granularity. */
export interface IncidentNotificationDeadlinesPayload {
    /** Optional: scope the scan to a single tenant. Omit for the
     *  system-wide hourly scan. */
    tenantId?: string;
}

export interface PolicyReviewReminderPayload {
    tenantId?: string;
}

/**
 * Audit Coherence S7 (2026-05-24) — access review overdue
 * escalation. Sister job to `access-review-reminder` — same payload
 * shape (tenant-scope opt-in), separate job because the fan-out
 * recipients are tenant admins, not the campaign reviewer.
 */
export interface AccessReviewOverdueEscalationPayload {
    tenantId?: string;
}

/** Task-due notification — in-app deadline reminders (7d / 1d / due day) */
export interface TaskDueNotificationPayload {
    /** Optional: scope the scan to a single tenant. Omit for the
     *  system-wide nightly scan. */
    tenantId?: string;
}

/** Company papers: overdue bells, and papers nobody looks after (Inflect Business P38) */
export interface CompanyPapersSweepPayload {
    /** Optional: one workspace. Omit for the daily sweep of every one. */
    tenantId?: string;
}

/** Evidence request due reminders — in-app 7d / 1d / due-day bells (#6040) */
export interface EvidenceRequestDueNotificationPayload {
    /** Optional: scope the scan to a single tenant. Omit for the
     *  system-wide daily scan. */
    tenantId?: string;
}

/** Infleqt Audit 4Uj — open drafts on their release date, as their scheduler (#6453) */
export interface EvidenceRequestReleasePayload {
    /** Optional: scope the run to a single tenant. Omit for the
     *  system-wide hourly run. */
    tenantId?: string;
}

/** Infleqt Audit 3e part 2 — the Monday summary email to client users (#6240) */
export interface ClientRequestDigestPayload {
    /** Optional: scope the run to a single tenant. Omit for the
     *  system-wide Monday run. */
    tenantId?: string;
}

/** Epic G-5 — exception expiry monitor */
export interface ExceptionExpiryMonitorPayload {
    /** Optional: scope the scan to a single tenant. Omit for the
     *  system-wide nightly scan. */
    tenantId?: string;
}

/**
 * Agent-proposal expiry sweep (OWASP ASI09) — moves PENDING proposals whose
 * review window has closed to the terminal EXPIRED status, and stamps a
 * deadline onto pre-`expiresAt` rows.
 *
 * Nothing is deleted: an expired proposal is the record of something an agent
 * asked for and no human agreed to. The sweep is BOOKKEEPING — the refusal to
 * approve past the deadline lives in the usecase and reads the clock, so a dead
 * worker costs tidiness rather than safety.
 */
export interface AgentProposalExpiryPayload {
    /** Optional: scope to a single tenant. Omit for the system-wide sweep. */
    tenantId?: string;
}

/**
 * Agent-proposal sample audit (OWASP ASI09) — draws a keyed random sample of
 * already-APPROVED proposals and opens a retrospective review on each, so the
 * disagreement rate is measurable. The only write seam for
 * `AgentProposalSampleAudit`; a human cannot open one by hand, or the sample
 * would stop being a sample.
 */
/**
 * Send the external writes a human approved (#2861). Sweeps
 * `ExternalWriteJournal` rows left PENDING by `approveAgentProposal`, re-reads
 * the prior state, refuses on drift, and settles each row. A missed run delays
 * approved writes; it cannot send an unapproved one.
 */
export interface ExternalWriteDispatchPayload {
    /** Optional: scope to a single tenant. Omit for the system-wide sweep. */
    tenantId?: string;
}

export interface AgentProposalSampleAuditPayload {
    /** Optional: scope to a single tenant. Omit for the system-wide sweep. */
    tenantId?: string;
}

/**
 * audit-workpaper-sample-review (#3677, step 3d) — draw the auditor agent's
 * workpapers for internal audit at the tenant's rate, assign each to a
 * third-line member who does not own the auditor (or record it UNASSIGNED with
 * a reason), re-draw what nobody can answer, and raise any dissent proposal a
 * failed answer left unraised.
 */
export interface AuditWorkpaperSampleReviewPayload {
    /** Optional: scope to a single tenant. Omit for the system-wide sweep. */
    tenantId?: string;
}

/**
 * audit-narrative-dispatch (#3749) — start one `audit-narrative` run per
 * tenant, for the period of its oldest un-narrated workpaper, as the auditor
 * agent that wrote it, under that agent's owner's permissions.
 */
export interface AuditNarrativeDispatchPayload {
    /** Optional: scope to a single tenant. Omit for the system-wide sweep. */
    tenantId?: string;
}

/** Evidence retention sweep */
export interface RetentionSweepPayload {
    tenantId?: string;
    dryRun?: boolean;
}

/** Vendor renewal/review deadline monitor */
export interface VendorRenewalCheckPayload {
    tenantId?: string;
}

/** Continuous vendor posture monitor (breach/attestation/TLS sweep). */
export interface VendorMonitoringPayload {
    /** Scope to one tenant; absent = sweep all tenants. */
    tenantId?: string;
    /** Scope to one vendor (ad-hoc re-run); absent = all enabled monitors. */
    vendorId?: string;
}

/** Deadline monitor — controls, policies, tasks, risks, test plans */
export interface DeadlineMonitorPayload {
    tenantId?: string;
    /** Detection windows in days. Default: [30, 7, 1] */
    windows?: number[];
}

/** Evidence expiry monitor — expiring/expired evidence detection */
export interface EvidenceExpiryMonitorPayload {
    tenantId?: string;
    /** Detection windows in days. Default: [30, 7, 1] */
    windows?: number[];
}

/**
 * Evidence stale-review sweep — flip past-due APPROVED evidence to NEEDS_REVIEW.
 *
 * Deliberately mirrors `EvidenceExpiryMonitorPayload`'s optional-tenant shape:
 * omitting `tenantId` sweeps every tenant in one `updateMany`, which is what the
 * cron does.
 */
export interface EvidenceStaleReviewSweepPayload {
    tenantId?: string;
}

/** Notification dispatch — monitor → grouped digest → outbox pipeline */
export interface NotificationDispatchPayload {
    tenantId?: string;
    /** Which categories to dispatch. Default: all */
    categories?: ('DEADLINE_DIGEST' | 'EVIDENCE_EXPIRY_DIGEST' | 'VENDOR_RENEWAL_DIGEST')[];
    /** Detection windows in days. Default: [30, 7, 1] */
    windows?: number[];
}

/**
 * Notification outbox flush — drain PENDING rows to the email provider.
 *
 * This job exists because the outbox's only SCHEDULED drain used to be the
 * tail of `daily-evidence-expiry` at 06:00, behind three unguarded awaits.
 * Anything enqueued outside that window — a 05:00 leaver disable telling a
 * manager their report's account is gone — waited for the next 06:00 tick,
 * and waited another 24h if one of the evidence sweeps threw first.
 *
 * `tenantId` is OPTIONAL and the two shapes mean different things. Absent is
 * the scheduled drain, which legitimately spans every tenant. Present narrows
 * it to one tenant, which is what an operator re-running a stuck queue wants —
 * and what the tenant-scoped admin route already does for the same reason:
 * `processOutbox` without a tenant sends EVERY tenant's mail, so a caller who
 * has one tenant in mind must say so.
 *
 * `limit` caps rows per pass. Optional so the schedule does not restate the
 * job's own default; present so an operator draining a backlog can widen one
 * run without editing the schedule.
 */
export interface NotificationOutboxFlushPayload {
    tenantId?: string;
    limit?: number;
}

/**
 * Inflect Business P02.3b — publish committed module events to their consumer
 * jobs (`jobs/module-outbox-dispatch.ts`). The scheduled pass names no
 * tenant and reads every workspace's unpublished events, oldest first.
 */
export interface ModuleOutboxDispatchPayload {
    /** One workspace's events only (an operator re-run). Absent: every workspace. */
    tenantId?: string;
    limit?: number;
}

/**
 * Inflect Business P05.3 — send the module task reminders whose time has
 * come. The scheduled pass names no tenant and reads every workspace's due
 * reminders, soonest first.
 */
export interface TaskReminderDispatchPayload {
    /** One workspace's reminders only (an operator re-run). Absent: every workspace. */
    tenantId?: string;
    limit?: number;
}

/**
 * Inflect Business P05.3 — re-derive waiting task reminders from the current
 * task versions. The scheduled pass names no tenant and rebuilds every
 * workspace holding a module.
 */
export interface TaskReminderRebuildPayload {
    /** One workspace only (the rollback's repair, or an operator re-run). Absent: every workspace holding a module. */
    tenantId?: string;
}

/**
 * Inflect Business P12.2c — the daily module subscription lifecycle pass. It
 * names no tenant: a subscription is an ORGANIZATION's, and the pass reads
 * every organization's, then writes each workspace's notices in that
 * workspace's audit context.
 */
export interface ModuleSubscriptionLifecyclePayload {
    requestId?: string;
}

/** #2657 — drain queued audit entries onto the hash chain. */
export interface AuditOutboxFlushPayload {
    tenantId?: string;
    limit?: number;
    maxAttempts?: number;
}

/** Daily compliance snapshot — KPI trend storage */
export interface ComplianceSnapshotPayload {
    tenantId?: string;
    /** Override snapshot date (ISO string). Default: today UTC */
    date?: string;
}

/** Automation Epic 5 — SLA breach sweep over RUNNING executions. */
export interface SlaMonitorPayload {
    /** Limit the sweep to one tenant (default: all). */
    tenantId?: string;
}

/** Automation Epic 7 — fire the next rule in a chain. */
export interface RuleChainDispatchPayload {
    tenantId: string;
    /** The next rule to run. */
    ruleId: string;
    /** The execution that triggered this chain step (lineage). */
    parentExecutionId: string;
    triggerEvent: string;
    data: Record<string, unknown>;
    /** Chain depth — a runtime cycle backstop (capped in the job). */
    depth: number;
    /**
     * The entity the chain started from (#5248). Carried link to link so an
     * action that keys on it — CREATE_TASK dedupes per entity — sees the same
     * entity at every step instead of collapsing every firing into one.
     * Optional: a job enqueued before this field existed carries none.
     */
    entityType?: string;
    entityId?: string;
}

/**
 * #3471 — the `INVOKE_AGENT` action's payload: start ONE workflow run for one
 * registered agent, under the rule owner's authority.
 *
 * Declared here rather than in the job module because `JobPayloadMap` is what
 * makes `enqueue('agent-invoke-dispatch', …)` typecheck at the call site — a
 * payload defined only beside its executor is a payload the queue cannot see.
 */
export interface AgentInvokeDispatchPayload {
    tenantId: string;
    /**
     * The person the rule acts as (`automation/acting-person.ts`), whose
     * permissions the run executes under.
     *
     * Nullable because `AutomationRule.createdByUserId` is — a rule can outlive
     * the account that wrote it. There is then no authority to inherit, and the
     * dispatcher refuses rather than reaching for a default.
     */
    ownerUserId: string | null;
    agentId: string;
    workflowKey: string;
    /** INPUT KEY -> EVENT FIELD NAME. Never free text. */
    inputMapping: Record<string, string>;
    /** The execution that fired the rule (lineage). */
    parentExecutionId: string;
    triggerEvent: string;
    data: Record<string, unknown>;
    /** Recursion depth, mirroring `SubflowDispatchPayload.depth`. */
    depth?: number;
    /** Epoch ms at which it first found the workspace full, set as it is put back to ask again. */
    waitingSince?: number;
}

/** VR-7 — sub-flow invocation: run a sub-flow group's entry rule, linked to
 * the invoking execution via parentExecutionId. */
export interface SubflowDispatchPayload {
    tenantId: string;
    /** The enclosing sub-flow group's ProcessNode.nodeKey (rules carry it as subFlowGroupId). */
    targetGroupId: string;
    /** The execution that invoked the sub-flow (lineage). */
    parentExecutionId: string;
    triggerEvent: string;
    data: Record<string, unknown>;
    /** The entity the invoking execution acted on (#5248), forwarded as for a chain step. */
    entityType?: string;
    entityId?: string;
    /**
     * Recursion depth, mirroring `RuleChainDispatchPayload.depth`.
     *
     * Absent on the first hop (treated as 1). A sub-flow whose entry rule
     * invokes its OWN group recursed forever before this existed: unlike
     * rule-chain-dispatch, which has enforced `MAX_CHAIN_DEPTH` since Epic 7,
     * this dispatcher had no cap at all — and `targetGroupId` is a free-form
     * string with no self-reference check, so `G → G` was one field edit away.
     */
    depth?: number;
}

/** PR-E — global cron sweep that fires SCHEDULE rules whose target entity is
 * due. No payload (scans every tenant's enabled SCHEDULE rules). */
export type ScheduleTriggerSweepPayload = Record<string, never>;

/** Weekly compliance digest — executive summary email */
export interface ComplianceDigestPayload {
    tenantId?: string;
    /** Override recipient emails (default: tenant ADMIN/OWNER members) */
    recipientOverrides?: string[];
    /** Number of days to include in trend summary (default: 7) */
    trendDays?: number;
}

/**
 * Epic B.3 — Master-KEK rotation, per-tenant scope.
 *
 * Enqueued by the tenant admin API after an operator has staged
 * `DATA_ENCRYPTION_KEY_PREVIOUS` alongside the new
 * `DATA_ENCRYPTION_KEY`. The job:
 *   1. Re-wraps the tenant's `encryptedDek`, and its `previousEncryptedDek`
 *      while a workspace rotation is open, under the primary KEK.
 *   2. Re-encrypts every v1 ciphertext belonging to this tenant
 *      under the primary KEK.
 *
 * Idempotent — the dual-KEK fallback transparently decrypts whatever
 * state the row is in, so a re-run after a crash continues from
 * wherever the last batch stopped.
 */
export interface KeyRotationPayload {
    tenantId: string;
    /** User who initiated — attribution on audit-log entries. */
    initiatedByUserId: string;
    /**
     * The API key the rotation was requested with, when it was requested with
     * one (#4386). Re-read for LIVENESS before any work: a key revoked or
     * expired while the job sat in the queue no longer authorises the request
     * that queued it. Absent for a session request, and for every payload
     * queued before this member existed.
     */
    apiKeyId?: string;
    /** Upstream request id for log correlation. */
    requestId?: string;
}

/**
 * Per-tenant DEK rotation re-encrypt sweep.
 *
 * Enqueued by `rotateTenantDek` after the atomic DEK swap, and again by the
 * daily `data-lifecycle` job once the previous DEK may be retired. The job:
 *   1. Walks every column that can hold a value under a tenant's DEK, not
 *      only the ones the manifest lists.
 *   2. For each row carrying a v2 ciphertext, decrypts under the
 *      previous DEK and re-encrypts under the new primary DEK.
 *   3. Clears `Tenant.previousEncryptedDek`, only when its hold is over, the
 *      sweep had no error and every value then opens under the new DEK alone.
 *
 * Idempotent — the dual-DEK fallback in the encryption middleware
 * means rows already rewritten under the new primary stay readable
 * if the job re-runs after a crash. The job's own decrypt path uses
 * the previous DEK directly (not the fallback) because rows that
 * primary-decrypt successfully are by definition NOT what we're
 * sweeping for.
 *
 * Mid-flight reads remain correct via the middleware's
 * `decryptWithKeyOrPrevious` fallback (the previous DEK stays
 * resolvable until the final UPDATE clears `previousEncryptedDek`).
 */
export interface TenantDekRotationPayload {
    tenantId: string;
    /** User who initiated — attribution on audit-log entries. Null for the daily job. */
    initiatedByUserId: string | null;
    /** Upstream request id for log correlation. */
    requestId?: string;
    /** Override SELECT batch size per (model, field). Default 500. */
    batchSize?: number;
}

/**
 * Automation event dispatch — one job per emitted domain event.
 *
 * The bus stamps `tenantId` and `emittedAt` on the event; the
 * dispatcher serializes the event through this payload to Redis.
 * Dates are ISO strings because BullMQ payloads are JSON-only.
 *
 * The worker (see `jobs/automation-event-dispatch.ts`):
 *   1. Loads enabled rules for `event.tenantId + event.event`.
 *   2. For each rule whose filter matches `event.data`, inserts a
 *      PENDING `AutomationExecution` row. The unique
 *      (tenantId, idempotencyKey) index is the dedupe lock — retries
 *      that compute the same key collide and the runner skips.
 *   3. Advances each claimed execution through RUNNING →
 *      SUCCEEDED / FAILED. Action handlers are out of scope for
 *      Epic 60 foundation; the outcome records what *would* have
 *      fired so the next epic can plug handlers in.
 */
export interface AutomationEventDispatchPayload {
    /** Required for tenant-safe rule lookup and RLS set_config. */
    tenantId: string;
    event: {
        event: string;
        tenantId: string;
        entityType: string;
        entityId: string;
        actorUserId: string | null;
        /** ISO string — bus Date serialized for Redis. */
        emittedAt: string;
        stableKey?: string;
        data: Record<string, unknown>;
    };
    /**
     * Epic 6 — manual re-trigger of a SINGLE rule. When set, only this rule
     * is considered (instead of every rule matching the event), and the
     * execution row records the given `triggeredBy` (default 'event').
     */
    targetRuleId?: string;
    triggeredBy?: string;
}

/**
 * evidence-import: unpack one ZIP into evidence, a file at a time. The payload
 * names the import and nothing else: the job reads the archive, who started it
 * and what every file is given from the import's row when it runs.
 */
export interface EvidenceImportPayload {
    tenantId: string;
    importId: string;
}

/**
 * Epic G-2 — Control Test Automation Scheduler.
 *
 * Repeatable BullMQ job that scans `ControlTestPlan` rows for due
 * scheduled runs and enqueues per-plan `control-test-runner` jobs.
 * Tenant-scopable for ad-hoc / CLI invocations; left unset for the
 * default cron tick (scans all tenants).
 *
 * `now` lets tests inject a deterministic clock; production callers
 * leave it unset so the executor uses real time.
 */
export interface ControlTestSchedulerPayload {
    tenantId?: string;
    /** ISO timestamp override — for deterministic tests + CLI replay. */
    nowIso?: string;
    /** When true, scan + log but do not enqueue or update plans. */
    dryRun?: boolean;
}

/**
 * Epic G-2 — Per-plan automation runner. The scheduler enqueues
 * one of these per claimed due plan; the runner (built in the next
 * G-2 prompt) executes the SCRIPT or INTEGRATION handler and links
 * the result evidence back to a fresh `ControlTestRun`.
 *
 * `scheduledForIso` is the `nextRunAt` value the scheduler stamped
 * when claiming the plan. It doubles as the dedupe key fragment in
 * the BullMQ jobId so two scheduler ticks racing on the same plan
 * cannot enqueue twice for the same intended execution instant.
 */
export interface ControlTestRunnerPayload {
    tenantId: string;
    testPlanId: string;
    scheduledForIso: string;
    /** Optional log-correlation id from the upstream scheduler invocation. */
    schedulerJobRunId?: string;
}

/** Webhook-driven sync pull */
export interface SyncPullPayload {
    ctx: {
        tenantId: string;
        userId: string;
        requestId: string;
        role: string;
        permissions: {
            canRead: boolean;
            canWrite: boolean;
            canAdmin: boolean;
            canAudit: boolean;
            canExport: boolean;
        };
    };
    mappingKey: {
        tenantId: string;
        provider: string;
        connectionId?: string;
        localEntityType: string;
        localEntityId: string;
        remoteEntityType: string;
        remoteEntityId: string;
    };
    remoteData: Record<string, unknown>;
    remoteUpdatedAtIso: string;
}

// ─── Job Name → Payload Map ───

/**
 * Central registry of all job names and their corresponding payload types.
 * This is the single source of truth for job typing across the system.
 *
 * To add a new job:
 *   1. Define a payload interface above
 *   2. Add an entry to this map
 *   3. Register a processor in the worker
 */
/** SP-3 — delta sync for one SharePoint connection. */
export interface SharePointDeltaSyncPayload {
    tenantId: string;
    connectionId: string;
    /** Member to attribute the re-imports to (an admin of the tenant). */
    actorUserId: string;
    /**
     * The API key the "Sync now" request was made with, when it was made with
     * one (#4386). The worker re-reads the key and runs with its authority AND
     * the actor's, refusing when the key is revoked, expired, gone or another
     * tenant's. Absent for a session request, for every SCHEDULED run (the
     * dispatcher borrows a member and no key is involved), and on every payload
     * queued before this member existed: all three run with the actor's
     * authority, as before.
     */
    apiKeyId?: string;
    triggeredBy: 'scheduled' | 'manual';
    requestId?: string;
}

/** SP-3 — fan-out cron: enqueue a delta sync per enabled SharePoint connection. */
export interface SharePointDeltaSyncDispatchPayload {
    requestId?: string;
}

/** SP-4 — pull a changed policy from SharePoint (enqueued by the Graph webhook). */
export interface SharePointPolicyPullPayload {
    tenantId: string;
    policyId: string;
    requestId?: string;
}

/** SP-4 — daily cron: renew every active policy Graph subscription (cross-tenant). */
export interface SharePointSubscriptionRenewPayload {
    requestId?: string;
}

/** RQ-2 — daily cron: scan every tenant's portfolio for appetite breaches (cross-tenant). */
export interface RiskAppetiteMonitorPayload {
    requestId?: string;
}

/** RQ-9 — daily cron: snapshot every tenant's risk + portfolio metrics (cross-tenant). */
export interface RiskSnapshotPayload {
    requestId?: string;
}

/** RQ-10 — daily cron: generate + deliver due scheduled reports (cross-tenant). */
export interface ReportDeliveryPayload {
    requestId?: string;
}

/** Business-KPI — 5-min cross-tenant DAU/MAU aggregation → gauge snapshot. */
export interface DauMauAggregatorPayload {
    requestId?: string;
}

/** Business-KPI — daily cross-tenant onboarding-abandonment sweep. */
export interface OnboardingAbandonmentPayload {
    requestId?: string;
}

/** NVD CVE sync — daily global CVE catalog ingestion + asset matching. */
export interface NvdCveSyncPayload {
    /** Override the first-run backfill window on an empty catalog (days). */
    backfillDays?: number;
}

/** Per-tenant AI compliance-posture summary regeneration (daily). */
export interface CompliancePostureSummaryPayload {
    tenantId: string;
}

/** Daily cross-tenant fan-out: enqueue a posture summary per active tenant. */
export interface CompliancePostureDispatchPayload {
    requestId?: string;
}

/**
 * `agent-run-reaper` — settle agentic workflow runs left `RUNNING` by an
 * executor that died (a pod eviction, an OOM kill, a rolling deploy).
 *
 * Cross-tenant by default: `tenantId` is OPTIONAL and narrows the sweep to one
 * tenant for an operator re-run. It is present rather than absent because the
 * job genuinely acts per tenant — every write goes through `withTenantDb` with
 * the row's own tenant — so the payload can express that scope honestly instead
 * of being exempted from carrying one.
 */
export interface AgentRunReaperPayload {
    /** Narrow the sweep to one tenant. Absent ⇒ every tenant. */
    tenantId?: string;
    requestId?: string;
}

/**
 * `a2a-push-delivery` — send the A2A push notifications that are due (#6123).
 *
 * Cross-tenant by default, like the reaper: every row carries its own tenant
 * and every write is made in that tenant's context. `tenantId` narrows it for
 * an operator re-run.
 */
export interface A2aPushDeliveryPayload {
    /** Narrow the sweep to one tenant. Absent ⇒ every tenant. */
    tenantId?: string;
    requestId?: string;
}

/**
 * `agent-365-telemetry-export` — send queued agent runs to Microsoft Agent 365
 * observability (#6338). Cross-tenant, like the A2A push sweep; `tenantId`
 * narrows it for an operator re-run.
 */
export interface Agent365TelemetryExportPayload {
    /** Narrow the sweep to one tenant. Absent ⇒ every tenant. */
    tenantId?: string;
    requestId?: string;
}

/**
 * `module-agent-run-results` — tell the modules how the agents' runs they asked
 * for ended (Islestone module 6.3c). Cross-tenant; `tenantId` narrows it for an
 * operator re-run.
 */
export interface ModuleAgentRunResultsPayload {
    /** Narrow the sweep to one tenant. Absent ⇒ every tenant. */
    tenantId?: string;
    requestId?: string;
}

/**
 * `agent-365-message-reply` — send the replies Teams and Outlook messages are
 * owed (#6341). Cross-tenant, like the telemetry export; `tenantId` narrows it
 * for an operator re-run.
 */
export interface Agent365MessageReplyPayload {
    /** Narrow the sweep to one tenant. Absent ⇒ every tenant. */
    tenantId?: string;
    requestId?: string;
}

/**
 * Execute an agent run that has already been CREATED and enqueued.
 *
 * ── WHY THE PAYLOAD IS THIS SMALL ───────────────────────────────────────────
 *
 * Two ids and nothing else. Everything the run needs to execute under the
 * right authority is already on the `WorkflowRun` row — `startedByUserId`,
 * `triggeredViaKeyId`, `agentId`, `policyCardVersion` — and reading it there
 * is the only way the job can be sure it is executing the run that was
 * authorised rather than a payload someone could have composed.
 *
 * NO `fromSeq`. The executor derives it from the steps actually recorded, so a
 * retry after a SIGTERM resumes from the last COMPLETED step rather than from
 * wherever the enqueuer guessed. That is what makes the retry safe: the run
 * cannot re-execute a step it already committed.
 */
/**
 * What enqueued a `managed-agents-provision-in-force` run (#5964): the Managed
 * Agents switch moving from off to on, or the stored engine moving to
 * Managed Agents.
 */
export type ProvisionInForceTrigger = 'SWITCH_ON' | 'ENGINE_CHOSEN';

/**
 * Provision a workspace's agent profile versions in force as Managed Agents
 * (#5964, owner decisions 2026-11-25). Enqueued by `setManagedAgentsSwitch`
 * and `setAgentDriverSetting`, each after its write committed.
 */
export interface ManagedAgentsProvisionInForcePayload {
    /** The workspace. */
    tenantId: string;
    /**
     * The owner whose write enqueued it. The job acts as them, their
     * membership re-read when it runs (`resolveMemberContext`), as approval
     * provisions in the approver's name.
     */
    requestedByUserId: string;
    /** Which write enqueued it, recorded with the outcome. */
    trigger: ProvisionInForceTrigger;
    /** The switch request's id, for log correlation. */
    requestId?: string;
}

export interface AgentRunExecutePayload {
    /** Tenant whose run this is. Required for isolation. */
    tenantId: string;
    /** The `WorkflowRun` to execute. */
    runId: string;
    /**
     * Epoch ms the engine's `RUNTIME_MS` clock is measured from, set by a
     * person's resume of a reasoning-engine run (#5534), and moved on by what the
     * run waited for a place in the worker (`agent-run-places.ts`). Absent on a
     * start that did not wait, so the clock runs from the run's own `startedAt`.
     *
     * In the PAYLOAD, not read off the row, because a BullMQ retry re-delivers
     * the same payload: a SIGTERM retry of a resumed segment keeps the resume's
     * base and does not buy a fresh hour, which a `Date.now()` taken in the
     * worker would. `executeQueuedWorkflowRun` ignores a value that is not a
     * finite time between the run's start and now, falling back to `startedAt`.
     */
    clockBase?: number;
    /**
     * WHICH SEGMENT this job executes (#5854 item 3): the epoch milliseconds
     * of the transition that authorised it, the same instant its job id names
     * (`agentRunExecuteJobId`). A BullMQ retry re-delivers the same payload, so
     * every attempt of one segment carries one value, and the first attempt
     * anchors it: a later attempt of the same segment knows it is a retry.
     * Compared for equality only, never as a clock. Absent on a job a build
     * that sent none enqueued: then no attempt is treated as a retry.
     */
    segment?: number;
    /**
     * THIS SEGMENT CONTINUES A PAUSED ONE (#5854, the owner's second decision
     * of 2026-11-25): the epoch milliseconds the run was PAUSED at (its row's
     * `updatedAt` before the resume's claim), set by a person's resume of a
     * run the SIGTERM drain paused, and by nothing else. On an engine whose
     * conversation is a session (Managed Agents) the segment then takes over
     * the paused segment's start in the ledger and reconnects to the session
     * that segment left open, unless the resume came too late for it
     * (`PAUSED_SESSION_RESUME_WINDOW_MS`, measured from this to `segment`, the
     * claim). Every other engine ignores it. Absent, as on a job from an older
     * build, the segment starts its own session, as before.
     */
    pausedAt?: number;
}

/**
 * Every key of `T` required to be PRESENT, keeping each key's own value type.
 *
 * The executor registrations name payload fields one by one rather than
 * spreading, because a payload forwarded opaquely is how a scoped job silently
 * becomes an unscoped one. That discipline is right and stays. What it lacked
 * was a way to tell "this field is deliberately not forwarded" from "nobody
 * updated this call site" — and an OPTIONAL field cannot tell them apart,
 * because `{tenantId, provider}` type-checks perfectly against a payload whose
 * third field is `requestedByUserId?: string`.
 *
 * That is not hypothetical. #2870 added `requestedByUserId` to
 * `IdentityLeaverPassPayload` and threaded it through the route and the job;
 * the executor in between kept naming two fields, the compiler had nothing to
 * say, and every manual leaver run recorded itself as an unattended schedule
 * for the life of the fix.
 *
 * Annotating the forwarded object with this type makes the NAMING mandatory
 * while leaving the VALUE optional — `Required<T>` would strip `| undefined`
 * from the value too and force a real user id onto the 05:00 dispatch, which
 * has none and should not invent one.
 */
export type NamesEveryField<T> = { [K in keyof Required<T>]: T[K] };

export interface JobPayloadMap {
    'agent-run-execute': AgentRunExecutePayload;
    'managed-agents-provision-in-force': ManagedAgentsProvisionInForcePayload;
    'health-check': HealthCheckPayload;
    'nvd-cve-sync': NvdCveSyncPayload;
    'automation-runner': AutomationRunnerPayload;
    'daily-evidence-expiry': DailyEvidenceExpiryPayload;
    'data-lifecycle': DataLifecyclePayload;
    'policy-review-reminder': PolicyReviewReminderPayload;
    'exception-expiry-monitor': ExceptionExpiryMonitorPayload;
    'retention-sweep': RetentionSweepPayload;
    'vendor-renewal-check': VendorRenewalCheckPayload;
    'vendor-monitoring': VendorMonitoringPayload;
    'deadline-monitor': DeadlineMonitorPayload;
    'evidence-expiry-monitor': EvidenceExpiryMonitorPayload;
    'evidence-stale-review-sweep': EvidenceStaleReviewSweepPayload;
    'notification-dispatch': NotificationDispatchPayload;
    'notification-outbox-flush': NotificationOutboxFlushPayload;
    'audit-outbox-flush': AuditOutboxFlushPayload;
    'module-outbox-dispatch': ModuleOutboxDispatchPayload;
    /** Islestone module A2d: each module's nightly jobs, once for every live workspace holding it. */
    'module-maintenance-dispatch': Record<string, never>;
    /** Islestone module A2d: the PM purge of items and projects deleted past the window, for one workspace. */
    'pm-work-item-purge': { tenantId: string };
    /** Islestone module A2d: the PM rewrite of a workspace's long sort keys, keeping their order. */
    'pm-work-item-sortkey-rebalance': { tenantId: string };
    /** Islestone module A6b: close a workspace's ended PM cycles and move their unfinished items on. */
    'pm-cycle-rollover': { tenantId: string };
    'pm-work-item-recurrence': { tenantId: string };
    'pm-intake-snooze-wake': { tenantId: string };
    'pm-intake-purge': { tenantId: string };
    /** Islestone module A12c: remind a workspace's people of PM work items due in a week, tomorrow and today. */
    'pm-work-item-due': { tenantId: string };
    /** Islestone module A12e: mail a workspace's members the PM daily digest. */
    'pm-notification-digest': { tenantId: string };
    /** Islestone module A12g: purge a workspace's PM notifications Done or read past the window. */
    'pm-notification-purge': { tenantId: string };
    /** Islestone module A9c: fetch one received email and make its intake request or follow-up. */
    'pm-intake-email-fetch': { tenantId: string; inboundId: string };
    /** Islestone module A38a: read one emailed reply and post it as its member's comment, or settle why not. */
    'pm-comment-email-fetch': { tenantId: string; inboundId: string };
    /** Islestone module A38a: queue again a workspace's pending emailed replies whose job was lost. */
    'pm-comment-email-sweep': { tenantId: string };
    /** Islestone module 6.3a: end a workspace's agent sessions whose agent fell silent, is stopped or no longer active. */
    'pm-delegate-session-sweep': { tenantId: string };
    /** Islestone module 8.4d: take the people who no longer see a project off its records: the project an act named, or each of a workspace whose clean-up is due. */
    'pm-access-cleanup': { tenantId: string; projectId?: string };
    /** Islestone module A38a: delete a workspace's emailed replies past 30 days, and its expired reply addresses. */
    'pm-comment-email-purge': { tenantId: string };
    /** Islestone module 6.5b2: bring the knowledge index up to date with a workspace's changed texts, one run at a time in the deployment. */
    'pm-knowledge-index': { tenantId: string };
    /** Islestone module 6.5b2: find a workspace's texts the knowledge index does not know, and passages of no record. */
    'pm-knowledge-upkeep': { tenantId: string };
    /** Islestone module A38b: Slack stopped a workspace's connection, as of a moment. */
    'pm-chat-event': { tenantId: string; connectionId: string; kind: 'app_uninstalled' | 'tokens_revoked'; at: string };
    /** Islestone module A38b: take the app out of a disconnected Slack workspace, then its token, links and row. */
    'pm-chat-teardown': { tenantId: string; connectionId: string };
    /** Islestone module A38c: the work items one Slack message links to, previewed for whoever posted it. */
    'pm-chat-preview': { tenantId: string; tenantSlug: string; connectionId: string; slackUserId: string; channel: string; target: { unfurlId: string } | { channel: string; shareTs: string }; links: string[] };
    /** Islestone module A38e: one automation rule's post to one Slack channel; a later `attempt` is a job of its own. */
    'pm-chat-channel-post': { tenantId: string; ruleId: string; executionId: string; channelId: string; workItemId: string | null; pageId: string | null; attempt: number };
    /** Islestone module A24: purge a workspace's PM pages deleted past the window. */
    'pm-page-purge': { tenantId: string };
    /** Islestone module A24: rewrite a workspace's long PM page sort keys. */
    'pm-page-sortkey-rebalance': { tenantId: string };
    /** Islestone module A27a: thin a workspace's automatic PM page versions. */
    'pm-page-version-compaction': { tenantId: string };
    /** Islestone module A11a: a workspace's PM search vectors that are missing or of an older revision; with a requester, every one, as that admin. */
    'pm-search-index-rebuild': { tenantId: string; force?: boolean; requestedByUserId?: string };
    /** Islestone module A20d: on a Monday, remind a workspace's people of last week's time they have not submitted. */
    'pm-timesheet-reminder': { tenantId: string };
    /** Islestone module A16: purge a workspace's PM goals and initiatives deleted past the window. */
    'pm-goal-purge': { tenantId: string };
    /** Islestone module A18a: each module's quarter-hour jobs, once for every live workspace holding it, while the deployment opens them. */
    'module-quarter-hour-dispatch': Record<string, never>;
    /** Islestone module A18a: queue a workspace's PM calendar runs and teardowns. */
    'pm-calendar-sync-dispatch': { tenantId: string };
    /** Islestone module A18a: bring one member's connected calendar up to date. */
    'pm-calendar-sync-connection': { tenantId: string; connectionId: string };
    /** Islestone module A18a: remove what was pushed to a calendar being disconnected, then its token and its rows. */
    'pm-calendar-teardown': { tenantId: string; connectionId: string };
    /** Islestone module A31a: detect, scan and store one finished upload. */
    'pm-file-check': { tenantId: string; uploadId: string };
    /** Islestone module A31b: make one available image's thumbnail and its stripped preview copy. */
    'pm-file-thumbnail': { tenantId: string; storedFileId: string };
    /** Islestone module A32b: scan one held file again, as the person who asked. */
    'pm-file-recheck': { tenantId: string; storedFileId: string; attachmentId: string; requestedByUserId: string };
    /** Islestone module A32f: draw a completed checklist record's PDF and file it on the record; `rerender` once more, when its check could not finish. */
    'pm-checklist-record-pdf': { tenantId: string; recordId: string; rerender?: boolean };
    /** Islestone module A33e: tell a completed checklist record's people, once; with no record named, of every one nobody was told of. */
    'pm-checklist-record-send': { tenantId: string; recordId?: string };
    /** Islestone module 7.4c: start the draft of every status report of a workspace whose period has ended, for its named writer. */
    'pm-status-report-draft': { tenantId: string };
    /** Islestone module 7.4c: send a filed status report to its recipient list, once; with no report named, every one whose sending is owed. */
    'pm-status-report-send': { tenantId: string; reportId?: string };
    /** Islestone module 8.3a: make an export of all of a workspace's project data; with no export named, ask again for those whose job was lost. */
    'pm-workspace-export': { tenantId: string; exportId?: string };
    /** Islestone module A34j: draw an electrical design's documentation pack and file it on its canvas, as the person who asked. */
    'pm-electrical-pack-pdf': { tenantId: string; pageId: string; requestedByUserId: string };
    /** Islestone module A31a: queue a workspace's due file checks, end its abandoned uploads and delete its removed files' bytes. */
    'pm-file-sweep': { tenantId: string };
    /** Islestone module A31a: purge a workspace's attachments removed or held past the window, and the files nothing names. */
    'pm-attachment-purge': { tenantId: string };
    /** Islestone module A35b: run the PM automation rules that listen to one recorded event. */
    'pm-automation-event-dispatch': { tenantId: string; eventId: string };
    /** Islestone module A35b: run a PM rule's Next or Otherwise rule after the execution it follows. */
    'pm-automation-rule-chain-dispatch': { tenantId: string; ruleId: string; sourceExecutionId: string; branch: 'next' | 'otherwise' };
    /** Islestone module A35d: run a PM automation execution a person asked for. */
    'pm-automation-execution-run': { tenantId: string; executionId: string };
    /** Islestone modules A35b and A36a: fire a workspace's recurring PM rules, end its stuck executions and queue its waiting events again. */
    'pm-automation-sweep': { tenantId: string };
    /** Islestone module A36a: fire a workspace's PM rules on a date that comes today. */
    'pm-automation-date-sweep': { tenantId: string };
    /** Islestone module A35b: purge a workspace's PM automation executions past 90 days. */
    'pm-automation-purge': { tenantId: string };
    /** Islestone module A37b: delete a workspace's idempotent requests past their 24 hours. */
    'pm-api-idempotency-purge': { tenantId: string };
    /** Islestone module A37c: one attempt of one webhook delivery. */
    'pm-webhook-delivery': { tenantId: string; deliveryId: string };
    /** Islestone module A37c: take back lapsed webhook attempts, queue due deliveries again and put due holds on. */
    'pm-webhook-upkeep': { tenantId: string };
    /** Islestone module A37d: delete a workspace's webhook deliveries past the log's 30 days. */
    'pm-webhook-purge': { tenantId: string };
    /** Islestone module A39a: read an import's file into the encrypted staged copy and plan every row. */
    'pm-import-dry-run': { tenantId: string; importId: string };
    /** Islestone module A39a: write one chunk of an import; `ordinal` is where the chain is, -1 for the project. */
    'pm-import-write': { tenantId: string; importId: string; ordinal: number };
    /** Islestone module A39a: delete what an import made and nobody changed since. */
    'pm-import-undo': { tenantId: string; importId: string };
    /** Islestone module A39a: start one workspace's stuck import again. */
    'pm-import-watchdog': { tenantId: string };
    /** Islestone module A39a: delete one workspace's staged copies past their 30 days. */
    'pm-import-staged-purge': { tenantId: string };
    /** Islestone module A39d: remove one workspace's import sources unused for 30 days, their credentials destroyed. */
    'pm-import-source-expiry': { tenantId: string };
    /** Inflect Business P05.3: send due module task reminders. */
    'task-reminder-dispatch': TaskReminderDispatchPayload;
    /** Inflect Business P05.3: re-derive waiting task reminders. */
    'task-reminder-rebuild': TaskReminderRebuildPayload;
    /** Inflect Business P12.2c: module term notices and ending lapsed subscriptions. */
    'module-subscription-lifecycle': ModuleSubscriptionLifecyclePayload;
    /** Inflect Business P04.1: CRM applies one published deal-stage event. */
    'crm-deal-stage-changed': ModuleEventJobPayload;
    /** Inflect Business P08.2: CRM reads one team mailbox into its inbox. */
    'crm-channel-sync': ModuleEventJobPayload;
    /** Inflect Business P08.2: CRM sends one queued inbox reply. */
    'crm-mail-reply-send': ModuleEventJobPayload;
    /** Inflect Business P09.2a2: CRM sends one batch of a campaign to the marketing sink. */
    'crm-campaign-dispatch': ModuleEventJobPayload;
    /** Inflect Business P09.2a2: CRM tells the marketing sink about one opt-out. */
    'crm-marketing-optout-push': ModuleEventJobPayload;
    /** Inflect Business P09.3a: CRM records what the marketing sink reported about its messages. */
    'crm-marketing-sink-events': ModuleEventJobPayload;
    /** Inflect Business P11.3a: CRM sweeps one workspace's enabled rules. */
    'crm-automation-sweep': CrmAutomationSweepPayload;
    /** CRM records the invoice an issuing module answered its request with (crm-invoice-issued/1). */
    'crm-invoice-issued': CrmInvoiceIssued;
    /** ERP answers a CRM invoice request with the invoice it issued. */
    'erp-crm-request-answer': ModuleEventJobPayload;
    /** Inflect Business P11.3a: enqueue each module's automation sweep per workspace. */
    'module-automation-sweep-dispatch': ModuleAutomationSweepDispatchPayload;
    /** Inflect Business P27: ERP opens one task for each effect nobody confirmed: one event, or a workspace's daily look. */
    'erp-unconfirmed-effect-watch': ModuleEventJobPayload | { tenantId: string };
    /** Inflect Business P27: ERP compares who should act for a company with what is in force. */
    'erp-authority-check': ModuleEventJobPayload;
    'sync-pull': SyncPullPayload;
    'compliance-snapshot': ComplianceSnapshotPayload;
    'sla-monitor': SlaMonitorPayload;
    'agent-run-reaper': AgentRunReaperPayload;
    'a2a-push-delivery': A2aPushDeliveryPayload;
    'agent-365-telemetry-export': Agent365TelemetryExportPayload;
    'agent-365-message-reply': Agent365MessageReplyPayload;
    'module-agent-run-results': ModuleAgentRunResultsPayload;
    /** Islestone module 9.1: the PM module's last whole week over the deployment, as numbers. */
    'module-weekly-numbers': Record<string, never>;
    'rule-chain-dispatch': RuleChainDispatchPayload;
    'subflow-dispatch': SubflowDispatchPayload;
    'agent-invoke-dispatch': AgentInvokeDispatchPayload;
    'schedule-trigger-sweep': ScheduleTriggerSweepPayload;
    'compliance-digest': ComplianceDigestPayload;
    'automation-event-dispatch': AutomationEventDispatchPayload;
    'key-rotation': KeyRotationPayload;
    'tenant-dek-rotation': TenantDekRotationPayload;
    'evidence-import': EvidenceImportPayload;
    'control-test-scheduler': ControlTestSchedulerPayload;
    'control-test-runner': ControlTestRunnerPayload;
    'access-review-reminder': AccessReviewReminderPayload;
    'access-review-overdue-escalation': AccessReviewOverdueEscalationPayload;
    'task-due-notification': TaskDueNotificationPayload;
    'company-papers-sweep': CompanyPapersSweepPayload;
    'evidence-request-due-notification': EvidenceRequestDueNotificationPayload;
    'client-request-digest': ClientRequestDigestPayload;
    'evidence-request-release': EvidenceRequestReleasePayload;
    'sharepoint-delta-sync': SharePointDeltaSyncPayload;
    'sharepoint-delta-sync-dispatch': SharePointDeltaSyncDispatchPayload;
    'sharepoint-policy-pull': SharePointPolicyPullPayload;
    'sharepoint-subscription-renew': SharePointSubscriptionRenewPayload;
    'risk-appetite-monitor': RiskAppetiteMonitorPayload;
    'risk-snapshot': RiskSnapshotPayload;
    'report-delivery': ReportDeliveryPayload;
    'dau-mau-aggregator': DauMauAggregatorPayload;
    'onboarding-abandonment-sweep': OnboardingAbandonmentPayload;
    'incident-notification-deadlines': IncidentNotificationDeadlinesPayload;
    'aws-posture-collect': AwsPostureCollectPayload;
    'compliance-posture-summary': CompliancePostureSummaryPayload;
    'compliance-posture-summary-dispatch': CompliancePostureDispatchPayload;
    'legacy-access-pull': LegacyAccessPullPayload;
    'legacy-reconcile': LegacyReconcilePayload;
    'agent-recert-packs-prepare': AgentRecertPacksPreparePayload;
    'identity-sync': IdentitySyncPayload;
    'identity-sync-dispatch': IdentitySyncDispatchPayload;
    'identity-leaver-pass': IdentityLeaverPassPayload;
    'identity-leaver-dispatch': IdentityLeaverDispatchPayload;
    'identity-joiner-pass': IdentityJoinerPassPayload;
    'identity-joiner-dispatch': IdentityJoinerDispatchPayload;
    'cloud-posture-collect-dispatch': CloudPostureCollectDispatchPayload;
    'azure-posture-collect': AzurePostureCollectPayload;
    'gcp-posture-collect': GcpPostureCollectPayload;
    'calendar-push-dispatch': CalendarPushDispatchPayload;
    'calendar-push-tenant': CalendarPushTenantPayload;
    'hris-sync': HrisSyncPayload;
    'hris-sync-dispatch': HrisSyncDispatchPayload;
    'agent-kill-switch-drill': AgentKillSwitchDrillPayload;
    'agent-proposal-expiry': AgentProposalExpiryPayload;
    'external-write-dispatch': ExternalWriteDispatchPayload;
    'agent-proposal-sample-audit': AgentProposalSampleAuditPayload;
    'audit-workpaper-sample-review': AuditWorkpaperSampleReviewPayload;
    'audit-narrative-dispatch': AuditNarrativeDispatchPayload;
    'agentic-evidence-emission': AgenticEvidenceEmissionPayload;
    'integration-passport-sweep': IntegrationPassportSweepPayload;
    'agent-owner-orphan-pass': AgentOwnerOrphanPassPayload;
    'agent-credential-hygiene': AgentCredentialHygienePayload;
    'agent-harness-estate-staleness': AgentHarnessEstateStalenessPayload;
    'agent-signing-directory-check': AgentSigningDirectoryCheckPayload;
    'audit-pack-snapshot-encryption': AuditPackSnapshotEncryptionPayload;
    'agent-fingerprint': AgentFingerprintPayload;
    'knowledge-index': KnowledgeIndexPayload;
    'notes-index': NotesIndexPayload;
    'nis2-external-extract': Nis2ExternalExtractPayload;
    'nis2-external-unpack': Nis2ExternalUnpackPayload;
    'nis2-external-evaluate': Nis2ExternalEvaluatePayload;
    'stored-upload-finish': StoredUploadFinishPayload;
    'audit-dataset-import': AuditDatasetImportPayload;
    'audit-dataset-summarise': AuditDatasetSummarisePayload;
    'audit-dataset-sweep': AuditDatasetSweepPayload;
}

/**
 * nis2-external-evaluate — evaluate an external NIS2 assessment's evidence
 * against the 116 gap questions (#6288). The payload names the run and
 * carries nothing else: the job reads the run, the assessment's passages and
 * the workspace's settings when it runs, and does nothing when the run is no
 * longer QUEUED.
 */
export interface Nis2ExternalEvaluatePayload {
    tenantId: string;
    runId: string;
    requestId?: string;
}

/**
 * nis2-external-unpack — open one ZIP uploaded into an external NIS2
 * assessment and take each document in it into the assessment (#6294). The
 * payload names the archive row and carries nothing else: the job reads the
 * row, its uploader and its stored bytes when it runs, and does nothing when
 * the archive is no longer PENDING.
 */
export interface Nis2ExternalUnpackPayload {
    tenantId: string;
    archiveId: string;
}

/** audit-dataset-import: import one client file into an audit. Ids only: what it reads is on the dataset's row. */
export interface AuditDatasetImportPayload {
    tenantId: string;
    datasetId: string;
}

/** audit-dataset-summarise: add up one imported dataset by item and by month. */
export interface AuditDatasetSummarisePayload {
    tenantId: string;
    datasetId: string;
}

/** audit-dataset-sweep: ask again for lost imports and missing summaries, and clear what ended ones left. Absent, every workspace. */
export interface AuditDatasetSweepPayload {
    tenantId?: string;
}

/** stored-upload-finish: turn one file received in pieces into its record. */
export interface StoredUploadFinishPayload {
    tenantId: string;
    uploadId: string;
}

/**
 * nis2-external-extract — read one file uploaded into an external NIS2
 * assessment into text chunks (#6287). The payload names the file row and
 * carries no text: the job reads the row and its stored bytes when it runs,
 * and does nothing when the row is no longer PENDING (removed, or read).
 */
export interface Nis2ExternalExtractPayload {
    tenantId: string;
    fileId: string;
    requestId?: string;
}

/**
 * knowledge-index — index one source row into the knowledge store (vector
 * store Phase 2.1, `docs/ai-architecture/weaviate.md`): cut its text into
 * chunks, store them encrypted, embed the ones that need a vector and file the
 * vectors through `VectorRepository`.
 *
 * All three fields REQUIRED: the unit is one row, and there is no sweep shape.
 * `sourceModel` is a string here (this file imports nothing) and is checked
 * against `KNOWLEDGE_SOURCE_MODELS` by the job, which refuses an unknown one by
 * name (`UNKNOWN_SOURCE_MODEL`). The payload carries no text: the job reads the
 * row itself, under RLS, when it runs, so a retry indexes the row as it is
 * then, never as it was when the job was queued.
 */
export interface KnowledgeIndexPayload {
    tenantId: string;
    /** A Prisma model name in `KNOWLEDGE_SOURCE_MODELS`, e.g. `PolicyVersion`. */
    sourceModel: string;
    sourceId: string;
    requestId?: string;
}

/**
 * notes-index — index the changed notes of one workspace's vault, a few a run
 * (`jobs/notes-index.ts`). Carries no note text and no path.
 */
export interface NotesIndexPayload {
    tenantId: string;
    requestId?: string;
    /** Set by the job itself when a walk needs another run: the last note read, and the walk's counts so far. */
    walk?: { afterId: string; indexed: number; failed: number };
}

/**
 * agent-fingerprint — the nightly agent behaviour fingerprint (Morpheus roadmap
 * Phase 1). `tenantId` absent is the scheduled sweep over the tenants the
 * operator named in `AGENT_BEHAVIOUR_DETECTOR_TENANTS`; present runs that one
 * tenant, and only if the same two keys admit it. Scores the UTC day before the
 * run; idempotent on (tenant, agent, day).
 */
export interface AgentFingerprintPayload {
    tenantId?: string;
}

/**
 * integration-passport-sweep — build every external agent connection's passport
 * from stored rows, compare it with the last one emitted, raise a Finding per
 * drift the specification defines, and emit the week's passports as Evidence
 * (#3672, `docs/integration-passport.md`).
 *
 * `tenantId` absent is the scheduled sweep, which DISCOVERS the tenants holding
 * an `mcp-server` connection or a recent passport artefact (the second is what
 * lets a tenant whose last connection vanished be told so). Present sweeps that
 * tenant only.
 *
 * `asOf` names the ISO week rather than reading the clock, ISO-8601 for the
 * reason `AgenticEvidenceEmissionPayload` gives. It names the week only: the
 * passports are built from the rows as they are when the pass runs. So the job
 * refuses a week that has not begun, and a tenant that already holds passports
 * for a later week refuses the pass (`conflict`) — rebuilt from today's rows,
 * an earlier week's evidence would state what was not true that week, and its
 * comparison would raise later weeks' changes again under its key. A re-run of
 * the newest week is a no-op by construction; a late run of a week that no later
 * week has superseded (a retry of a tenant that failed) evidences that week
 * with the rows as stored when it runs. See `runIntegrationPassportSweep`.
 */
export interface IntegrationPassportSweepPayload {
    tenantId?: string;
    asOf?: string;
}

/**
 * agent-owner-orphan-pass — stop the agents whose accountable owner has left
 * (#3670). `tenantId` absent is the scheduled sweep, which DISCOVERS the
 * tenants holding an agent or a non-DISABLED orphan-pass mode; present runs
 * exactly that tenant, which is what the integration test drives. What a pass
 * may DO is the tenant's own `agentOrphanPassMode`, not anything here.
 */
export interface AgentOwnerOrphanPassPayload {
    tenantId?: string;
}

/**
 * agent-credential-hygiene — raise findings for weak agent credentials
 * (#3670). `tenantId` absent is the scheduled sweep; present runs one tenant.
 * Findings only: no shape of this payload writes a credential.
 */
export interface AgentCredentialHygienePayload {
    tenantId?: string;
}

/**
 * agent-harness-estate-staleness — raise a finding per client estate whose last
 * complete scan is older than the health rule allows (#3741). `tenantId` absent
 * is the scheduled sweep, which DISCOVERS the tenants using the harness;
 * present runs that tenant, and records a row even when it declares no estate.
 * Findings only: no shape of this payload writes an estate or a scan.
 */
export interface AgentHarnessEstateStalenessPayload {
    tenantId?: string;
}

/**
 * agent-signing-directory-check — read every recorded signing key directory
 * once (Agent Pay 2.4). `tenantId` absent is the scheduled sweep over every
 * live workspace with one recorded; present narrows it to that workspace.
 */
export interface AgentSigningDirectoryCheckPayload {
    tenantId?: string;
}

/**
 * audit-pack-snapshot-encryption — encrypt audit-pack snapshots written in
 * plaintext before #5150, under each tenant's own DEK (#5455). `tenantId`
 * absent is the scheduled sweep, which finds every tenant holding a plaintext
 * snapshot; present runs that one tenant. No shape of this payload decrypts,
 * deletes or rewrites a value that is already ciphertext.
 */
export interface AuditPackSnapshotEncryptionPayload {
    tenantId?: string;
}

/**
 * agent-kill-switch-drill — prove the agent kill switch still stops an agent.
 *
 * `tenantId` is OPTIONAL and the two shapes mean different things. Absent is the
 * scheduled sweep: it DISCOVERS the tenants that run agents and drills each one.
 * Present drills exactly that tenant, which is what an operator wants after
 * changing anything on the boundary and what the integration test drives.
 *
 * Optional rather than a second job name, because a fan-out job and a per-tenant
 * job here would differ only in one `if` — and `SCHEDULED_JOBS` declaration order
 * is not execution order, so two entries would be two places to read the wrong
 * sequence from.
 */
export interface AgentKillSwitchDrillPayload {
    tenantId?: string;
}

/**
 * agentic-evidence-emission — turn agent receipts, AI decision records, harness
 * scans, probe runs and agents' spending authority into evidence attached to the
 * controls they discharge.
 *
 * `tenantId` absent is the scheduled sweep, which DISCOVERS the tenants holding
 * a live control linked to a target requirement. Present emits for exactly that
 * tenant, which is what an operator wants after installing the ASI pack and what
 * the integration test drives.
 *
 * `asOf` names the period rather than reading the clock. Emission is idempotent
 * on `(tenant, control, kind, period)`, so a backfill for an earlier month is an
 * ordinary re-run rather than a special path — and a test can emit for a named
 * month without depending on when it runs. ISO-8601, because a job payload is
 * serialised through BullMQ and a `Date` would arrive as a string anyway.
 */
export interface AgenticEvidenceEmissionPayload {
    tenantId?: string;
    asOf?: string;
}

/** aws-posture connector — run one tenant connection's benchmark + collect evidence. */
export interface AwsPostureCollectPayload {
    tenantId: string;
    connectionId: string;
}

/** azure-posture connector — run one tenant connection's benchmark + collect evidence. */
export interface AzurePostureCollectPayload {
    tenantId: string;
    connectionId: string;
}

/** gcp-posture connector — run one tenant connection's benchmark + collect evidence. */
export interface GcpPostureCollectPayload {
    tenantId: string;
    connectionId: string;
}

/** hris-sync — sync one BambooHR connection's roster into Employee. */
export interface HrisSyncPayload {
    tenantId: string;
    connectionId: string;
}

/** hris-sync-dispatch — fan out an hris-sync per enabled HRIS connection. */
export interface HrisSyncDispatchPayload {
    _?: never;
}

/** identity-sync — sync one Okta / Google Workspace connection's directory. */
export interface IdentitySyncPayload {
    tenantId: string;
    connectionId: string;
}

/**
 * One legacy access pull, for one connection.
 *
 * `connectionId` is required and there is deliberately no fan-out sibling: a
 * pull is an ON-DEMAND act an administrator asks for, not a nightly sweep.
 * Recertification reads a snapshot somebody chose to take, and a scheduled pull
 * would quietly re-read a customer's access tables on a cadence nobody
 * consented to.
 */
export interface LegacyAccessPullPayload {
    tenantId: string;
    connectionId: string;
}

/**
 * One reconciliation run, over one snapshot.
 *
 * `snapshotId` and not `connectionId`: a run reconciles a snapshot somebody
 * CHOSE, and a connection has many. Naming the connection would make the job
 * pick one — most likely the newest — and "which snapshot was this run about"
 * is the question every resolution it writes is keyed on.
 *
 * On demand for the same reason the pull is. A run decides which legacy
 * accounts are claimed to belong to which people, and the design defers even a
 * scheduled PULL; a reconcile on a cadence would re-decide that nightly against
 * a roster nobody re-checked.
 */
export interface LegacyReconcilePayload {
    tenantId: string;
    snapshotId: string;
}

/**
 * Prepare an AGENT access review's reviewer packs off the request (#5317).
 * Enqueued by `requestAgentReviewPacks` when a campaign needs more pack runs
 * than one request should hold (`SYNC_PACK_RUN_LIMIT`), with a job id fixed
 * per campaign (`agentPackPreparationJobId`) so a second press finds the first.
 */
export interface AgentRecertPacksPreparePayload {
    /** Tenant of the campaign. Required for isolation. */
    tenantId: string;
    accessReviewId: string;
    /**
     * The person who asked. The job runs as them, re-read when it runs
     * (`resolveInitiatorContext`): a member who left, was deactivated or lost
     * `access_reviews.create` or the admin tier in between is refused, and
     * nothing is prepared on their behalf.
     */
    requestedByUserId: string;
    /** The asking request's id, for log correlation. */
    requestId?: string;
}

export interface IdentityLeaverPassPayload {
    tenantId: string;
    /**
     * The DIRECTORY, not the connection.
     *
     * `ConnectedIdentityAccount` carries no connectionId, so a pass is scoped to
     * a (tenant, provider) — the writer factory refuses outright when that pair
     * has more than one enabled connection, rather than addressing a disable at
     * a forest the account may not live in.
     */
    provider: string;
    /**
     * WHO asked, when a human did — #2843.
     *
     * Absent for the 05:00 dispatch, which is what "scheduled" honestly means.
     * Present and a REAL `User.id` when the off-schedule route enqueued this,
     * because the execution row this pass writes used to say
     * `triggeredBy: 'scheduled'` either way. An operator reconstructing a
     * directory write from the durable artefacts was told an unattended
     * schedule did it, and the only way back was knowing to join
     * `IDENTITY_LEAVER_PASS_REQUESTED` audit rows on timestamp + provider — a
     * join no artefact mentions.
     *
     * It carries the user id rather than a bare `'manual'` flag because the
     * journal's `actorUserId` has the same hole and the same answer: the id
     * fixes both, a flag would fix neither.
     *
     * A claim about who ASKED, never a grant (#4400). The pass re-reads this
     * member's authority when it runs and acts as them only while they still
     * hold the key the route asserted; otherwise it runs as the scheduled pass
     * does and records the refusal (`resolvePassActor`).
     */
    requestedByUserId?: string;
}

/**
 * No tenantId, deliberately — this is the cross-tenant fan-out, and the tenant
 * is what it DISCOVERS. Its child `IdentityLeaverPassPayload` carries one and is
 * not exempt from the isolation audit.
 */
export interface IdentityLeaverDispatchPayload {
    [key: string]: never;
}

export interface IdentityJoinerPassPayload {
    tenantId: string;
    /**
     * WHO asked, when a human did — the joiner half of #2895.
     *
     * Same field, same meaning and same absence rule as the leaver's: absent
     * for the 04:30 dispatch, which is what "scheduled" honestly means, and a
     * real `User.id` when the off-schedule route enqueued this.
     *
     * The joiner had no such field at all, so `identity-joiner-run.ts` wrote
     * `triggeredBy: 'scheduled'` on every execution row and the route could
     * only put the requester in a log line. The leaver's fix (#2870) never
     * reached here because the joiner had nothing to thread.
     *
     * A claim about who ASKED, never a grant (#4400), as for the leaver: the
     * pass re-reads this member's authority when it runs (`resolvePassActor`).
     */
    requestedByUserId?: string;
    /**
     * The DIRECTORY, not the connection — the same unit the leaver uses, and for
     * a joiner-specific reason on top of the leaver's.
     *
     * Both of the pass's directory-derived inputs are provider-scoped:
     * `hasFreshLink` (a fresh Entra link says nothing about Active Directory)
     * and `observedAddresses` (the collision read is one directory's
     * enumeration). An unscoped pass would answer ALREADY_PROVISIONED and
     * ACCOUNT_OBSERVED from a union of directories the create would not have
     * gone to.
     */
    provider: string;
}

/**
 * No tenantId, deliberately — this is the cross-tenant fan-out, and the tenant
 * is what it DISCOVERS. Its child `IdentityJoinerPassPayload` carries one and is
 * not exempt from the isolation audit.
 */
export interface IdentityJoinerDispatchPayload {
    [key: string]: never;
}

/** identity-sync-dispatch — fan out an identity-sync per enabled connection. */
/** calendar-push-dispatch — cron fan-out, one child per tenant with a connection. */
export interface CalendarPushDispatchPayload {
    // no fields — cron-triggered global fan-out
    _?: never;
}

/** calendar-push-tenant — one tenant's connected users, visited in process. */
export interface CalendarPushTenantPayload {
    tenantId: string;
}

export interface IdentitySyncDispatchPayload {
    // no fields — cron-triggered global fan-out
    _?: never;
}

/** crm-automation-sweep — sweep one workspace's enabled CRM rules (Inflect Business P11.3a). */
export interface CrmAutomationSweepPayload {
    tenantId: string;
}

/** module-automation-sweep-dispatch — enqueue each module's sweep per workspace with an enabled rule. */
export interface ModuleAutomationSweepDispatchPayload {
    // no fields — cron-triggered global fan-out
    _?: never;
}

/** cloud-posture-collect-dispatch — fan out a posture collect per enabled connection. */
export interface CloudPostureCollectDispatchPayload {
    // no fields — cron-triggered global fan-out
    _?: never;
}

/** Union of all valid job names */
export type JobName = keyof JobPayloadMap;

/** Extract the payload type for a given job name */
export type JobPayload<T extends JobName> = JobPayloadMap[T];

// ─── Default Queue Options ───

/** Default retry/backoff settings per job */
export const JOB_DEFAULTS: Record<JobName, {
    attempts: number;
    backoff: { type: 'exponential' | 'fixed'; delay: number };
    removeOnComplete: number | boolean;
    removeOnFail: number | boolean;
}> = {
    'agent-recert-packs-prepare': {
        // ONE attempt. Every refusal it can reach is a fact a retry seconds
        // later does not change (the requester lost the key, the preparer was
        // killed, the packs exist), and a retry of a run that broke would start
        // every page's workflow run again. The page shows the failure and the
        // person presses Prepare again, which removes the failed job first.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 100,
        removeOnFail: 200,
    },
    'legacy-reconcile': {
        // NOT retried, same reasoning as the pull it follows. A refusal is
        // already a PARTIAL execution row carrying a named reason — the snapshot
        // was not COMPLETE, the roster was not FRESH — and both are conditions a
        // retry a second later cannot change. Retrying would turn a fact an
        // administrator needs to read into three identical rows.
        attempts: 1,
        backoff: { type: 'fixed', delay: 1_000 },
        removeOnComplete: 100,
        removeOnFail: 100,
    },
    'legacy-access-pull': {
        // NOT retried, and that is the useful behaviour rather than the lazy one.
        // A refusal already lands as a PARTIAL snapshot carrying a named reason,
        // which is what an administrator who pressed the button needs to see; a
        // silent retry that succeeds hides that the customer's server is flaky.
        // And a retry would mostly be inert anyway — attempt one holds the
        // per-connection lock under a 30-minute lease, so a prompt retry returns
        // SKIPPED_LOCKED rather than re-reading anything.
        attempts: 1,
        backoff: { type: 'fixed', delay: 1_000 },
        removeOnComplete: 100,
        removeOnFail: 100,
    },
    'managed-agents-provision-in-force': {
        // ONE attempt. Each version's provisioning is idempotent on its own
        // record (`readProvision`), but a provider failure between creating
        // the agent at Anthropic and recording it would create a second agent
        // on an automatic retry. A failure is recorded on the audit trail
        // instead, and turning the switch off and on again re-runs it.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'agent-run-execute': {
        // RETRIED, and the retry is the point. A SIGTERM mid-run leaves the
        // row RUNNING with its completed steps committed; the executor derives
        // `fromSeq` from those, so an attempt resumes rather than restarts.
        //
        // Three attempts cannot triple the cost: the run budget is seeded from
        // what earlier segments already spent (`actionsAlready`, `spent.TOKENS`),
        // and `RUNTIME_MS` is measured from the RUN's own start — or, for a
        // person's resume, from the `clockBase` that resume put in the payload
        // (#5534) — never from the attempt, so a retry re-delivers the same
        // base and halts at the wall clock instead of buying a fresh one.
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'health-check': {
        attempts: 1,
        backoff: { type: 'fixed', delay: 1000 },
        removeOnComplete: 100,
        removeOnFail: 200,
    },
    'nvd-cve-sync': {
        // One attempt — the incremental cursor (max lastModifiedAt) means the
        // next daily run resumes from where this one stopped, so a transient
        // failure self-heals without retry storms against NVD's rate limit.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'aws-posture-collect': {
        // One attempt — a posture run shells out to Powerpipe against live AWS
        // (slow, rate-limited); a transient failure is picked up by the next
        // scheduled run rather than retried in a storm.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'calendar-push-dispatch': {
        // One attempt. The dispatcher only enqueues; a transient Redis failure
        // is picked up by tomorrow's run, and retrying a fan-out is how one
        // blip becomes a second pass over everyone's calendar.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'calendar-push-tenant': {
        // One attempt. This entry USED to be load-bearing for a second reason
        // that no longer holds: JOB_DEFAULTS was inert for cron-scheduled jobs
        // (registerSchedules passed no opts, so BullMQ fell back to the queue
        // default of 3 exponential attempts), and this job got its 1 only
        // because it arrives via enqueue(). registerSchedules now passes opts,
        // so both paths honour this entry and the asymmetry is gone.
        //
        // One is also the right number on its own merits: runUserPushGuarded
        // converts every failure into a recorded outcome and returns, so
        // nothing reaches the queue to retry; and the sweep is idempotent by
        // contentHash, with FAILED rows re-pushed and PENDING_DELETE rows
        // re-deleted, so the next scheduled run IS the retry.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'identity-leaver-pass': {
        // ONE attempt, and this is a correctness constraint rather than
        // rate-limit courtesy. The journal's INDETERMINATE handling assumes one
        // dispatch per decision: a write whose result was never confirmed leaves
        // a row a LATER pass reconciles by re-reading the account. Three
        // attempts in ~35 seconds would mint a fresh set of journal rows per
        // try, and the second and third could not tell their own predecessors'
        // rows from a real unconfirmed write. Retrying here destroys the
        // evidence the retry would need. Tomorrow's dispatch picks it up.
        attempts: 1,
        backoff: { type: 'fixed', delay: 1000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'agentic-evidence-emission': {
        // ONE attempt. Not for safety — the artefact identity makes a re-run a
        // no-op — but because a retry within the same minute would recompute an
        // identical population and rewrite the same rows, which is work that
        // proves nothing. The sweep is daily and every failure it logs is
        // retried by tomorrow's tick, on a population that has actually moved.
        attempts: 1,
        backoff: { type: 'fixed', delay: 1000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'integration-passport-sweep': {
        // ONE attempt. Not for safety — the pass is idempotent per ISO week, so a
        // retry would find its own findings and artefacts and write nothing — but
        // because a systematic failure (a key that no longer decrypts, a lock
        // timeout on a large tenant) would fail the same way three times in
        // ~35 seconds, and should surface once. Each tenant's failure is caught
        // inside the sweep and counted; next Sunday is the retry.
        attempts: 1,
        backoff: { type: 'fixed', delay: 1000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'agent-owner-orphan-pass': {
        // ONE attempt. A pass that stops agents is not retried three times in
        // ~35 seconds: each attempt writes an execution row and rings a bell
        // per orphan, and at AUTOMATIC each would re-run the containment. Every
        // tenant's failure is already its own ERROR row; tomorrow's tick is the
        // retry, on a population that has actually moved.
        attempts: 1,
        backoff: { type: 'fixed', delay: 1000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'agent-credential-hygiene': {
        // ONE attempt. The reconcile is idempotent on (rule, credential), so a
        // retry would rewrite nothing — and also prove nothing. Tomorrow's tick
        // is the retry.
        attempts: 1,
        backoff: { type: 'fixed', delay: 1000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'agent-signing-directory-check': {
        // ONE attempt. A directory checked today is not read again today, so a
        // retry could only repeat the recordings that failed, and each attempt
        // writes an execution row per workspace. Tomorrow's tick is the retry.
        attempts: 1,
        backoff: { type: 'fixed', delay: 1000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'agent-harness-estate-staleness': {
        // ONE attempt. The reconcile is idempotent per estate — a retry would
        // find its own findings and open nothing — but each attempt writes an
        // execution row per tenant, and three rows for one morning would make
        // "did it run?" harder to read, not easier. Tomorrow's tick is the retry.
        attempts: 1,
        backoff: { type: 'fixed', delay: 1000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'audit-pack-snapshot-encryption': {
        // ONE attempt. The work is idempotent — a row once encrypted is never
        // selected again — so a retry minutes later would meet the same fault
        // on the same rows. Tomorrow's tick is the retry.
        attempts: 1,
        backoff: { type: 'fixed', delay: 1000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'agent-fingerprint': {
        // ONE attempt. The pass is idempotent on (tenant, agent, day), so a
        // retry would find the scored days and write nothing — but it would
        // add an execution row per tenant. Tomorrow's tick scores tomorrow's
        // day; a missed night is re-run by hand with `tenantId`.
        attempts: 1,
        backoff: { type: 'fixed', delay: 1000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'audit-dataset-import': {
        // Safe to run again after any stop. A fault is counted on the dataset,
        // which ends it by name at the tenth; after these tries the sweep asks
        // again. Nothing is kept once it ends, because the job's id is the
        // dataset's and a kept one would block that ask.
        attempts: 8,
        backoff: { type: 'exponential', delay: 10_000 },
        removeOnComplete: true,
        removeOnFail: true,
    },
    'audit-dataset-summarise': {
        // A summary that failed is recorded on the dataset, and the sweep asks for
        // it again; these tries are for a database that is away. Nothing is kept,
        // because the job's id is the dataset's.
        attempts: 3,
        backoff: { type: 'exponential', delay: 10_000 },
        removeOnComplete: true,
        removeOnFail: true,
    },
    'audit-dataset-sweep': {
        // The next run, ten minutes later, is the retry.
        attempts: 1,
        backoff: { type: 'fixed', delay: 1000 },
        removeOnComplete: 100,
        removeOnFail: 100,
    },
    'stored-upload-finish': {
        // Every step can be repeated, and what a retry cannot change is
        // recorded on the upload rather than thrown. Eight tries over about
        // twenty minutes ride out a store or a database that is away; after
        // them the upload is asked for again when its page looks at it, or by
        // the daily sweep. Nothing is kept once it ends, because the job's id
        // is the upload's and a kept one would block that next ask.
        attempts: 8,
        backoff: { type: 'exponential', delay: 10_000 },
        removeOnComplete: true,
        removeOnFail: true,
    },
    'nis2-external-evaluate': {
        // ONE attempt. The run claims itself QUEUED → RUNNING and every ending
        // is written on it with its reason; a retry would find it RUNNING and
        // do nothing, and a re-run is the person's decision (it costs a model
        // call per domain).
        attempts: 1,
        backoff: { type: 'fixed', delay: 1000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'nis2-external-extract': {
        // ONE attempt. Every way a read can end is written on the file's row
        // with its reason, including a parser that was down, and the page
        // offers to read a failed file again. A silent retry would leave the
        // row PENDING with nothing saying why it has not been read.
        attempts: 1,
        backoff: { type: 'fixed', delay: 1000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'nis2-external-unpack': {
        // The same engine as `evidence-import`, and the same reasons.
        attempts: 8,
        backoff: { type: 'exponential', delay: 10_000 },
        removeOnComplete: true,
        removeOnFail: true,
    },
    'knowledge-index': {
        // RETRIED, because a retry can only finish what an attempt started:
        // chunks are kept by content hash and a chunk whose vector already
        // carries its hash is not embedded again, so a second attempt skips
        // the batches the first stored. Only a transient embedding failure (a
        // timeout, a refused connection, a 5xx) is retried at all; every other
        // failure is named and marked `noRetry`. The backoff gives a busy
        // `tei-embed` (one CPU, about 0.7 s a passage) room to drain, and is
        // longer than Docling's restart (about 50 s to load its models after
        // a crash), so a retry after a parser outage meets the parser back up
        // rather than reloading (owner, 2026-12-12; it was 30 s, and both
        // retries of an OOM-killed parse landed while Docling reloaded).
        attempts: 3,
        backoff: { type: 'exponential', delay: 120_000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'notes-index': {
        // As `knowledge-index`: a retry skips every note already covered.
        attempts: 3,
        backoff: { type: 'exponential', delay: 120_000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'agent-kill-switch-drill': {
        // ONE attempt, and it is a correctness constraint rather than courtesy.
        // Each run WRITES: a drill row, an Evidence row, and — when it fails — a
        // Finding. Three attempts in ~35 seconds against a genuinely broken kill
        // switch would raise three CRITICAL Findings for one fault, which is how
        // a real signal becomes noise people close in bulk. The drill is also
        // idempotent only in the sense that it lifts its own canary first; a
        // retry racing the previous attempt's `finally` would fight over that
        // row. Tomorrow's tick is the retry.
        attempts: 1,
        backoff: { type: 'fixed', delay: 1000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'identity-leaver-dispatch': {
        // The dispatcher only enqueues, and its job ids are deterministic per
        // (tenant, provider, UTC day) — so a retry cannot double-dispatch.
        attempts: 1,
        backoff: { type: 'fixed', delay: 1000 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'identity-joiner-pass': {
        // ONE attempt. The pass writes no directory and no HRIS, so this is not
        // the leaver's journal argument — it is about the ARTEFACT. Each run
        // inserts one IntegrationExecution row holding a decision per starter,
        // and the seven-day DRY_RUN window is read by counting and comparing
        // those rows against what HR and IT actually did. Three attempts in ~35
        // seconds would put three rows on one morning, and an observation window
        // that cannot tell a run from a retry is not an observation window.
        // Tomorrow's dispatch is the retry.
        attempts: 1,
        backoff: { type: 'fixed', delay: 1000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'identity-joiner-dispatch': {
        // The dispatcher only enqueues, and its job ids are deterministic per
        // (tenant, provider, UTC day) — so a retry cannot double-dispatch.
        attempts: 1,
        backoff: { type: 'fixed', delay: 1000 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'identity-sync': {
        // One attempt — a directory pull hits a rate-limited vendor API; a
        // transient failure is picked up by the next scheduled fan-out.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'identity-sync-dispatch': {
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 20,
        removeOnFail: 50,
    },
    'cloud-posture-collect-dispatch': {
        // One attempt. A failed fan-out is picked up by tomorrow's run, and a
        // retry would re-enqueue collects that the first attempt already
        // queued — duplicated Powerpipe runs are the expensive kind of
        // duplicate.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'azure-posture-collect': {
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'gcp-posture-collect': {
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'hris-sync': {
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'hris-sync-dispatch': {
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 20,
        removeOnFail: 50,
    },
    'automation-runner': {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 500,
        removeOnFail: 1000,
    },
    'sla-monitor': {
        attempts: 2,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    // Two attempts, not three. The sweep is idempotent (the reap is a
    // conditional `updateMany` on `status: 'RUNNING'`), so a retry is safe —
    // but the failures it can hit are a dead database or a halt somebody
    // declared, and neither is fixed by a third go.
    'agent-run-reaper': {
        attempts: 2,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    // One attempt. Each push keeps its own attempt count and back-off in its
    // row, so a queue retry would only send the same batch again a few seconds
    // early; the next minute's run is the retry.
    'a2a-push-delivery': {
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    // One attempt, as the A2A push sweep: each export keeps its own attempt
    // count and back-off in its row, and the next sweep is the retry.
    'agent-365-telemetry-export': {
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    // One attempt, as the telemetry export: each reply keeps its own attempt
    // count and back-off in its row, and the next sweep is the retry.
    'agent-365-message-reply': {
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    // Tried again: a count writes nothing but the metrics, and a second one of
    // the same week sets the same numbers. The next would be a week away.
    'module-weekly-numbers': {
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 10,
        removeOnFail: 50,
    },
    // One attempt, as the replies above: each request keeps its own attempt
    // count and back-off in its row, and the next sweep is the retry.
    'module-agent-run-results': {
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'rule-chain-dispatch': {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 500,
        removeOnFail: 1000,
    },
    'subflow-dispatch': {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 500,
        removeOnFail: 1000,
    },
    // #3471. Same shape as the sub-flow dispatcher it mirrors, for the same
    // reason: a refusal is a RETURN, so the only thing retries can mean here is
    // that the enqueue or the run start itself failed.
    'agent-invoke-dispatch': {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 500,
        removeOnFail: 1000,
    },
    'schedule-trigger-sweep': {
        attempts: 2,
        backoff: { type: 'exponential', delay: 10000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'daily-evidence-expiry': {
        attempts: 2,
        backoff: { type: 'exponential', delay: 10000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'data-lifecycle': {
        attempts: 2,
        backoff: { type: 'exponential', delay: 10000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'policy-review-reminder': {
        attempts: 2,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'access-review-reminder': {
        attempts: 2,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'access-review-overdue-escalation': {
        attempts: 2,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'task-due-notification': {
        attempts: 2,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'company-papers-sweep': {
        attempts: 2,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'evidence-request-due-notification': {
        attempts: 2,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'evidence-request-release': {
        // A retry is safe: each opening asks that the draft is still the one
        // its scheduler dated for today, and a failure is recorded only on a
        // draft still carrying the same date.
        attempts: 2,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'client-request-digest': {
        // A retry is safe: the outbox dedupe key names the reader and run-day.
        attempts: 2,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'sharepoint-delta-sync': {
        // One retry on a transient Graph/storage blip; delta tokens make a
        // re-run idempotent (already-imported eTags are skipped).
        attempts: 2,
        backoff: { type: 'exponential', delay: 10000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'sharepoint-delta-sync-dispatch': {
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'sharepoint-policy-pull': {
        attempts: 2,
        backoff: { type: 'exponential', delay: 10000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'sharepoint-subscription-renew': {
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'risk-appetite-monitor': {
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'risk-snapshot': {
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'report-delivery': {
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'dau-mau-aggregator': {
        // Idempotent snapshot refresh — a failed run is harmless; the
        // next 5-min run recomputes from scratch. No retry needed.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 20,
        removeOnFail: 50,
    },
    'onboarding-abandonment-sweep': {
        // Fire-once window means a retry could double-count; keep at 1.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 20,
        removeOnFail: 50,
    },
    'incident-notification-deadlines': {
        // Idempotent (status transitions + dedupeKey'd notifications),
        // so a retry is safe.
        attempts: 2,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'exception-expiry-monitor': {
        attempts: 2,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'retention-sweep': {
        attempts: 2,
        backoff: { type: 'exponential', delay: 10000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'vendor-renewal-check': {
        attempts: 2,
        backoff: { type: 'exponential', delay: 10000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'vendor-monitoring': {
        // One attempt — the sweep is idempotent (posture events dedupe by
        // fingerprint, findings by sourceRef) and re-runs daily, so a
        // transient failure self-heals on the next cycle without a retry storm
        // against the public breach / TLS feeds.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'deadline-monitor': {
        attempts: 2,
        backoff: { type: 'exponential', delay: 10000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'evidence-expiry-monitor': {
        attempts: 2,
        backoff: { type: 'exponential', delay: 10000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'evidence-stale-review-sweep': {
        attempts: 2,
        backoff: { type: 'exponential', delay: 10000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'notification-dispatch': {
        attempts: 2,
        backoff: { type: 'exponential', delay: 10000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'notification-outbox-flush': {
        // ONE attempt, and the cadence is why. This runs every ten minutes, so
        // "retry" already has a name: the next tick. A BullMQ retry five
        // seconds after a failure re-enters the same dead SMTP host or the same
        // unreachable database, and three of those per tick turns an outage
        // into a retry storm against a third party's mail server.
        //
        // Nothing is lost by declining the retry. A row is claimed atomically
        // before its send and its `attempts` column is the optimistic-
        // concurrency token, so a pass that dies mid-batch leaves every
        // unclaimed row PENDING for the next pass and every claimed one
        // accounted for. Per-MESSAGE retry is a different mechanism that still
        // applies: `processOutbox` gives each row three attempts before it goes
        // permanently FAILED, and those are spread across ticks rather than
        // burned inside one.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'audit-outbox-flush': {
        // ONE attempt, for the same reason as `notification-outbox-flush`:
        // this runs every five minutes, so "retry" already has a name — the
        // next tick. A BullMQ retry seconds after a failure re-enters the same
        // unreachable database.
        //
        // Nothing is lost by declining it. Each row is claimed atomically
        // before its replay and `attempts` is the optimistic-concurrency
        // token, so a pass that dies mid-batch leaves unclaimed rows PENDING
        // for the next pass. Per-ROW retry is the separate mechanism that
        // still applies: five attempts with backoff before a row is parked
        // FAILED, and a parked row is never deleted.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'module-maintenance-dispatch': {
        // ONE attempt: tomorrow's pass enqueues again, and the per-day job ids
        // keep a re-run the same day from enqueueing twice.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 30,
        removeOnFail: 100,
    },
    'pm-work-item-purge': {
        // Retried: each batch is its own transaction and a retry starts from
        // what is left, so a failed run deletes nothing twice.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-work-item-sortkey-rebalance': {
        // Retried: each project is one transaction that rewrites its keys in
        // order, so a retry rewrites only the projects still past the bound.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-cycle-rollover': {
        // Retried: each team is one transaction, a cycle closes by a
        // conditional update and the schedule's windows are refused twice by
        // the overlap check, so a retry changes only what is left.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-work-item-recurrence': {
        // Retried: each occurrence is claimed on its stamped date by a
        // conditional update in the copy's own transaction, backed by the
        // occurrence unique, so a retry makes only what is left.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-intake-snooze-wake': {
        // Retried: each request wakes by a conditional update (still snoozed,
        // still due), so a retry wakes only what is left.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-intake-purge': {
        // Retried: each batch deletes only rows decided before the window, so
        // a retry deletes only what is left.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-work-item-due': {
        // Retried: a reminder's key names its item, person, window and day, so
        // a retry writes only what is left.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-notification-digest': {
        // Retried: a digest's key names its address and day, so a retry mails
        // only whom the first attempt did not reach.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-notification-purge': {
        // Retried: a row already deleted is not found again.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-chat-event': {
        // Retried: local writes alone, and a connection already stopped changes nothing.
        attempts: 3,
        backoff: { type: 'exponential', delay: 10_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-chat-teardown': {
        // Retried: Slack may throttle or be down, and an app taken out before is
        // told apart. The connection waits in DISCONNECTING meanwhile.
        attempts: 5,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-chat-preview': {
        // Not retried: a preview that comes late is worth less than none twice.
        attempts: 1,
        backoff: { type: 'exponential', delay: 10_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-chat-channel-post': {
        // One attempt a job: the usecase queues the next one itself, after the wait
        // Slack asked for (`CHAT_POST_ATTEMPTS`), and a post is never made twice by a
        // redelivery it did not choose.
        attempts: 1,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-comment-email-fetch': {
        // Retried: the reply is claimed per attempt under a lease, a settled one
        // is skipped, and a message becomes one comment by its hash. The
        // attempts are the usecase's `COMMENT_EMAIL_MAX_ATTEMPTS`, whose last
        // one settles the reply FAILED.
        attempts: 5,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-comment-email-sweep': {
        // Retried: it only queues what is still pending, under one id per reply and attempt.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-delegate-session-sweep': {
        // Retried: a session ends once, by a claim, and an ended one is not read again.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-access-cleanup': {
        // Retried: it takes off whoever is still named, a page a transaction, and finds nobody the second time.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-comment-email-purge': {
        // Retried: a page a transaction, deleting only what is past its days.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-knowledge-index': {
        // ONE attempt: what it did is settled source by source, and the next quarter hour
        // queues it again.
        attempts: 1,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-knowledge-upkeep': {
        // Retried: each step takes only what is still missing, outdated or without a record.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-intake-email-fetch': {
        // Retried: the delivery is claimed per attempt by a conditional
        // update, a settled one is skipped, and a message is stored once by
        // its hash. The attempts are the usecase's `INBOUND_MAX_ATTEMPTS`,
        // whose last one settles the delivery FAILED.
        attempts: 5,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-page-purge': {
        // Retried: each pass deletes whole groups deleted before the window,
        // in its own transaction, so a retry deletes only what is left.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-page-version-compaction': {
        // Retried: one page a transaction, deleting only what the rule names,
        // so a retry finds only what is left.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-search-index-rebuild': {
        // Retried: one page a transaction, each source written over its own
        // row, so a retry writes only what is still missing or of an older revision.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-page-sortkey-rebalance': {
        // Retried: one sibling group a transaction, keeping its order, so a
        // retry rewrites only the groups still holding a long key.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-timesheet-reminder': {
        // Retried: a reminder already written collapses on its key.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-goal-purge': {
        // Retried: each pass deletes a page of rows deleted before the window,
        // in its own transaction, so a retry deletes only what is left.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'module-quarter-hour-dispatch': {
        // ONE attempt: the next pass is a quarter of an hour away, and the
        // bucketed job ids keep a re-run in it from enqueueing twice.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 30,
        removeOnFail: 100,
    },
    'pm-calendar-sync-dispatch': {
        // ONE attempt, as above: the next quarter of an hour queues what this one could not.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-calendar-sync-connection': {
        // Retried: an insert is recorded before it is sent and looked up
        // before it is sent again, so a retry never makes a second event. A
        // refused token and a throttle return and are not retried here.
        attempts: 3,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-calendar-teardown': {
        // Retried: an event's row goes only after the event did, so a retry
        // removes what is left. After the last attempt the dispatcher queues it again.
        attempts: 5,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-file-check': {
        // ONE attempt: a check that got no answer writes when its next one is
        // due and queues it with that delay, and the quarter-hour sweep queues
        // whatever stopped half way once its lease lapses.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-file-thumbnail': {
        // Retried: a store that did not answer. An image that cannot be read is
        // not: it ends with no copies, and the file is still downloaded.
        attempts: 3,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-file-recheck': {
        // Retried: a store that did not answer. A scanner that did not is not:
        // the file stays held, and a person may ask again in the next hour (the
        // job's id names the file and the hour).
        attempts: 3,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-checklist-record-pdf': {
        // Retried: a store that did not answer. The quarter-hour sweep asks
        // again, for a day, for a record that still has no PDF; a run that finds
        // one draws nothing.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-checklist-record-send': {
        // Retried: one transaction a record, whose audit entry is the memory of
        // it, so a retry tells nobody twice. The quarter hour asks again.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-status-report-draft': {
        // Retried: one draft a definition and period, asked again under the
        // definition's lock, so a retry starts none twice. The quarter hour asks again.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-status-report-send': {
        // Retried: one transaction a report, whose row says it was sent, so a retry
        // tells nobody twice. The quarter hour asks again.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-workspace-export': {
        // Retried: a store or a database that did not answer. A retry goes on from the
        // last part stored; after that the quarter hour asks again, and an export whose
        // runs store nothing ends as failed.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-electrical-pack-pdf': {
        // ONE attempt, as in Islestone: the person who asked sees that none came
        // and may ask again. Its id names the canvas, so a canvas has at most one
        // on its way, and it is not kept: a kept one would swallow the next request.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: true,
        removeOnFail: true,
    },
    'pm-file-sweep': {
        // ONE attempt: the next quarter of an hour takes what this one left.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-attachment-purge': {
        // Retried: a page a transaction, deleting only what is past the window,
        // so a retry finds only what is left.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-automation-event-dispatch': {
        // Retried: a rule the event already ran has its row and is not run
        // again. After the last attempt the quarter-hour sweep queues it.
        attempts: 3,
        backoff: { type: 'exponential', delay: 10_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-automation-rule-chain-dispatch': {
        // Retried: the execution it follows is its key, so it runs once.
        attempts: 3,
        backoff: { type: 'exponential', delay: 10_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-automation-execution-run': {
        // Retried: only a pending execution is begun, so it runs once.
        attempts: 3,
        backoff: { type: 'exponential', delay: 10_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-automation-sweep': {
        // ONE attempt: the next quarter of an hour takes what this one left.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-automation-date-sweep': {
        // Retried: a fire that ran is not made again, and one still waiting runs once.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-automation-purge': {
        // Retried: a page a transaction, deleting only what is past the
        // window, so a retry finds only what is left.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-api-idempotency-purge': {
        // Retried: a page a transaction, deleting only what is past its expiry.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-webhook-delivery': {
        // ONE attempt: a delivery has its own schedule of eight, kept on its row.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-webhook-upkeep': {
        // Retried: each step takes only what is still due, so a retry finds what is left.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-webhook-purge': {
        // Retried: a page a transaction, deleting only what is past the log's days.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-import-dry-run': {
        // ONE attempt: a failure stops the import with its code, and the person
        // starts a new dry run. Removed when it ends, so the watchdog may
        // enqueue the same id again.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: true,
        removeOnFail: true,
    },
    'pm-import-write': {
        // ONE attempt a chunk: an interrupted one left nothing, and the watchdog
        // or a resume runs it again under the same id, so none is kept.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: true,
        removeOnFail: true,
    },
    'pm-import-undo': {
        // As a chunk: what is deleted stays deleted, and it begins again.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: true,
        removeOnFail: true,
    },
    'pm-import-watchdog': {
        // ONE attempt: the next pass is a quarter of an hour away.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 100,
        removeOnFail: 100,
    },
    'pm-import-staged-purge': {
        // Retried: a retry deletes only what is still due.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'pm-import-source-expiry': {
        // Retried: a retry removes only what is still unused.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'module-outbox-dispatch': {
        // ONE attempt: the next pass is a minute away and claims with SKIP
        // LOCKED, so a pass that dies leaves its rows unpublished for that one.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'task-reminder-dispatch': {
        // ONE attempt: the next pass is a minute away, and each reminder is
        // decided under its own row lock, so a pass that dies leaves the rest
        // waiting for it.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'task-reminder-rebuild': {
        // Idempotent: it re-derives every waiting reminder from the tasks as
        // they are, so a retry repeats nothing.
        attempts: 3,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: 20,
        removeOnFail: 100,
    },
    'module-subscription-lifecycle': {
        // Idempotent: an ending is one event per subscription version, fixed
        // to the day, and a notice one row per person and anchor, so a retry
        // ends nothing twice and tells nobody twice.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 20,
        removeOnFail: 100,
    },
    'crm-deal-stage-changed': {
        // Retried: the consumer stamps the event consumed in the transaction
        // of its effect, so a run that failed left nothing and a retry
        // applies the event once.
        attempts: 5,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'crm-channel-sync': {
        // Retried: every message is stored once per provider id and every
        // page is written only from the cursor it was read from, so a retry
        // of a run that failed part way writes nothing twice.
        attempts: 3,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'crm-mail-reply-send': {
        // Retried, and still never sent twice: a retry finds the reply no
        // longer QUEUED once a run has claimed it, and leaves it. A reply
        // claimed by a run that then failed reads UNKNOWN for a person.
        attempts: 3,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'crm-campaign-dispatch': {
        // Retried, and still never sent twice: each recipient is claimed
        // once, and a claimed delivery is settled in one transaction that
        // first asks whether the sink already holds its key.
        attempts: 5,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'crm-marketing-optout-push': {
        // Retried: the sink keeps a fact once, by its id, so a retry tells it
        // nothing twice.
        attempts: 5,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'crm-marketing-sink-events': {
        // Retried: CRM records each event once, by the sink's id, under a
        // lock per event, so a retry records nothing twice.
        attempts: 5,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'crm-automation-sweep': {
        // Retried: a sweep only emits events, and each firing is unique by
        // rule, deal and idle period, so a second sweep creates nothing twice.
        attempts: 3,
        backoff: { type: 'exponential', delay: 10000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'crm-invoice-issued': {
        // Retried: the invoice is linked once per issuer's document, under
        // the intent's lock, so a retry links nothing twice.
        attempts: 5,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'erp-crm-request-answer': {
        // Retried: the event is consumed with the hand-over, and the same
        // answer handed over twice is applied once.
        attempts: 5,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'erp-unconfirmed-effect-watch': {
        // Retried: a task's key is the effect's, so a second look opens
        // nothing twice, and the watch never sends anything.
        attempts: 3,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'erp-authority-check': {
        // Retried: the event is consumed in the transaction of its task.
        attempts: 5,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'module-automation-sweep-dispatch': {
        // One attempt: a failed fan-out is picked up by the next four-hour
        // run, and each sweep it enqueues is deduped per bucket.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 50,
        removeOnFail: 100,
    },
    'sync-pull': {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 100, // Important for dedupe: allow same id after completion
        removeOnFail: 500,
    },
    'compliance-snapshot': {
        attempts: 2,
        backoff: { type: 'exponential', delay: 10000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'compliance-digest': {
        attempts: 2,
        backoff: { type: 'exponential', delay: 15000 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'automation-event-dispatch': {
        // Fire-and-forget per event: a failed dispatch tries a couple
        // of times (transient DB/Redis blips) before landing on the
        // dead-letter list. Aggressive removeOnComplete keeps the
        // queue from filling up under event-heavy tenants.
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: 1000,
        removeOnFail: 2000,
    },
    'key-rotation': {
        // Do NOT auto-retry: a partial rotation needs operator review.
        // The job is idempotent, so the operator can re-enqueue after
        // investigating; we'd rather they see "this one failed" in the
        // completed-with-errors state than have the queue silently
        // retry and potentially compound the problem.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'tenant-dek-rotation': {
        // Same posture as key-rotation: a partial sweep means
        // `Tenant.previousEncryptedDek` is still populated and reads
        // continue working via the dual-DEK fallback. The queue does not
        // retry; the daily `data-lifecycle` job enqueues the sweep again
        // while the previous DEK is still there and its hold is over.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 100,
        removeOnFail: 500,
    },
    'evidence-import': {
        // As `stored-upload-finish`: every step can be repeated, what a retry
        // cannot change is recorded on the import, and a kept job would block
        // the next ask, because its id is the import's.
        attempts: 8,
        backoff: { type: 'exponential', delay: 10_000 },
        removeOnComplete: true,
        removeOnFail: true,
    },
    'control-test-scheduler': {
        // Tick is a pure read-then-claim — DB optimistic-lock guards
        // against duplicate claims if a tick crashes mid-flight and
        // BullMQ retries. Two attempts gives one retry on a transient
        // Redis/DB blip; beyond that the next 5-minute tick will
        // catch up so further retries just add log noise.
        attempts: 2,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'control-test-runner': {
        // Per-plan execution. Two attempts handles a transient
        // integration / DB blip; the jobId is keyed to the
        // `scheduledForIso` instant so a retry that completes after
        // the next scheduler tick has already enqueued the next
        // window's job will not overlap.
        attempts: 2,
        backoff: { type: 'exponential', delay: 10000 },
        removeOnComplete: 500,
        removeOnFail: 1000,
    },
    'compliance-posture-summary': {
        // Idempotent upsert of one cached row — a failed run self-heals on
        // the next daily fan-out, so no retry storm against the (optional) LLM.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 200,
        removeOnFail: 500,
    },
    'compliance-posture-summary-dispatch': {
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'external-write-dispatch': {
        // ONE attempt. Every refusal this pass reaches is TERMINAL — the rung was
        // narrowed, the pairing withdrawn, the record drifted — and each settles
        // the row, so a retry would find nothing to redo. The one case a retry
        // could help is a send that threw, and that settles INDETERMINATE
        // precisely because nobody can say whether it arrived: re-sending it
        // might apply the change twice.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'agent-proposal-expiry': {
        // A retry is safe here and worth having: expiry is a conditional
        // `updateMany` over rows whose deadline has passed, so a second run
        // finds the ones the first did not reach and re-finds none it did.
        attempts: 3,
        backoff: { type: 'fixed', delay: 30_000 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'agent-proposal-sample-audit': {
        // ONE attempt, and it is a correctness constraint rather than courtesy —
        // the same reasoning as `identity-leaver-pass`. This job DRAWS a sample.
        // A retry after a partial run draws again, so the second attempt would
        // enlarge the sample beyond what `sampleSizeFor` decided and make the
        // disagreement rate a statistic over a population nobody chose. A missed
        // week is recoverable; a silently doubled draw is not detectable.
        attempts: 1,
        backoff: { type: 'fixed', delay: 0 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'audit-narrative-dispatch': {
        // RETRIED: a retry cannot start a second run for a tenant, because a
        // tenant that started a narrative run within the spacing window is
        // skipped (`NARRATIVE_RUN_SPACING_HOURS`), whoever started it; and a
        // day without a dispatch leaves a period un-narrated for another day.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
    'audit-workpaper-sample-review': {
        // RETRIED, unlike the ASI09 sampler above, because here a retry cannot
        // enlarge anything. Each workpaper's draw is a pure function of (seed,
        // epoch, id, rate) and its row is keyed (tenantId, workpaperId), so a
        // second attempt re-decides every workpaper the same way and inserts
        // nothing twice; a re-assignment moves only a row nobody can answer;
        // and a dissent's proposal is raised once per review whatever calls it.
        // A monthly job that gives up on one transient error leaves internal
        // audit a month without a queue.
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 50,
        removeOnFail: 200,
    },
};

/** The queue every job uses (BullMQ supports named jobs within a queue), unless the operator gives CRM and ERP jobs their own: `queue-routing.ts`. */
export const QUEUE_NAME = 'inflect-jobs';
