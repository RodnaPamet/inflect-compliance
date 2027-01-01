import { RequestContext } from '../types';
import { TaskRepository, TaskLinkRepository, TaskCommentRepository, TaskWatcherRepository, TaskFilters, TaskListParams } from '../repositories/TaskRepository';
import { assertCanReadTasks, assertCanWriteTasks, assertCanCreateTask, assertCanAssignTasks, assertCanCommentOnTasks } from '../policies/task.policies';
import { assertCanAdmin } from '../policies/common';
import { assertCanReadEvidence } from '../policies/evidence.policies';
import { assertCanDoAuditFieldwork } from '../policies/audit-fieldwork.policies';
import { assertMayLinkCompletionTarget, assertMaySetCompletionTargets } from '../policies/task-completion-targets.policies';
import { logEvent } from '../events/audit';
import { emitAutomationEvent } from '../automation';
import { enqueueEmail } from '../notifications/enqueue';
import { createTaskDueNotification } from '../notifications/task-due';
import { createAssignmentNotification } from '../notifications/assignment';
import { createWatcherNotifications, type WatcherActivityKind } from '../notifications/watcher';
import {
    WATCH_DETAIL,
    WATCH_DETAIL_SEPARATOR,
    watchDueDetail,
    watchStatusDetail,
} from '@/lib/notifications/stock-notifications';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import { env } from '@/env';
import { notFound, badRequest, forbidden } from '@/lib/errors/types';
import { sanitizePlainText, sanitizeUrlText } from '@/lib/security/sanitize';
import { validateTaskMetadata } from '../schemas/json-columns.schemas';
import { logger } from '@/lib/observability/logger';
import { cachedListRead, bumpEntityCacheVersion } from '@/lib/cache/list-cache';
import type { PrismaTx } from '@/lib/db-context';
import {
    checkTaskTransition,
    formatTransitionError,
    isTerminalStatus,
    REVIEW_TASK_STATUS,
    taskStatusDisplayName,
} from '../domain/task-status';
import { getSlaStatus } from '../services/sla';
import { reconcileTaskSource } from './task-source-reconcile';
import { restoreEntity } from './soft-delete-operations';
import { createHash } from 'crypto';
import {
    memberCanSignOffTasks,
    REVIEWER_CANNOT_SIGN_OFF,
    REVIEWER_CANNOT_SIGN_OFF_MESSAGE,
    REVIEWER_ELIGIBILITY_SELECT,
} from './task-reviewer-eligibility';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { CONFINED_ROLES } from '@/lib/roles';
import { parsePaperKey } from '@/lib/company-papers/standing';
import { refuseModuleTaskWrite } from './task-module';
import { assertLinkedPaperEvidenceNamesNobody, assertPaperEvidenceNamesNobody } from './company-papers-evidence';
import { LEGACY_TASK_TYPE_PAGE, pageOfRecordKind } from '@/lib/modules/legacy-surfaces';
import { assertHoldsRecordKind, assertReachesPages } from '@/lib/server/module-policy-surface.server';

// Every tasks route reaches the domain through this module (see
// tests/unit/tasks-routes-authz.test.ts); the checklist verb lives in its own
// file and is re-exported here so that stays true.
export { setTaskChecklistItem } from './task-checklist';

// ─── Type-Specific Validation ───

type TaskType = 'AUDIT_FINDING' | 'CONTROL_GAP' | 'INCIDENT' | 'IMPROVEMENT' | 'TASK';

/** The types whose relevance rule is not satisfied by the type alone. */
const LINK_QUALIFIED_TYPES = new Set<TaskType>(['AUDIT_FINDING', 'CONTROL_GAP', 'INCIDENT']);

/**
 * Display names for the link-qualified types, matching `tasks.typeLabels`
 * in `messages/en.json`. The relevance refusal reaches the user verbatim,
 * so it names the type as the Type picker does, not as the enum value.
 */
const LINK_QUALIFIED_TYPE_NAMES: Record<'AUDIT_FINDING' | 'CONTROL_GAP' | 'INCIDENT', string> = {
    AUDIT_FINDING: 'Audit Finding',
    CONTROL_GAP: 'Control Gap',
    INCIDENT: 'Incident',
};

/**
 * Does deciding this row's rule require reading its `TaskLink` rows?
 * False for an unconstrained type and false when `controlId` already
 * satisfies the rule — the two cases that need no read at all.
 */
function needsLinkLookup(type: TaskType, controlId: string | null | undefined): boolean {
    return LINK_QUALIFIED_TYPES.has(type) && !controlId;
}

/**
 * The relevance rule itself, decided from data ALREADY in memory:
 * - AUDIT_FINDING / CONTROL_GAP: must have controlId OR a link to CONTROL/FRAMEWORK_REQUIREMENT
 * - INCIDENT: must have controlId OR a link to CONTROL/ASSET
 * - TASK / IMPROVEMENT: no additional requirement
 *
 * Pure and synchronous so the batch gate can resolve every task's
 * links in ONE query and still throw exactly what the single-task
 * path throws, message for message.
 */
function assertTypeRelevance(
    type: TaskType,
    controlId: string | null | undefined,
    linkEntityTypes: string[],
    /** Prefix for the refusal message — the bulk path names the offending id. */
    prefix = '',
): void {
    if (!needsLinkLookup(type, controlId)) return;

    if (type === 'AUDIT_FINDING' || type === 'CONTROL_GAP') {
        if (!linkEntityTypes.includes('CONTROL') && !linkEntityTypes.includes('FRAMEWORK_REQUIREMENT')) {
            throw badRequest(
                `${prefix}${LINK_QUALIFIED_TYPE_NAMES[type]} tasks must have a control, or a link to a control or framework requirement.`
            );
        }
    }

    if (type === 'INCIDENT') {
        if (!linkEntityTypes.includes('CONTROL') && !linkEntityTypes.includes('ASSET')) {
            throw badRequest(
                `${prefix}${LINK_QUALIFIED_TYPE_NAMES.INCIDENT} tasks must have a control, or a link to a control or asset.`
            );
        }
    }
}

/** Single-task form: read this task's links (only when needed), then apply the rule. */
async function validateTypeRelevance(
    db: PrismaTx,
    ctx: RequestContext,
    taskId: string,
    type: TaskType,
    controlId: string | null | undefined,
    prefix = '',
) {
    if (!needsLinkLookup(type, controlId)) return;
    const links = await TaskLinkRepository.listByTask(db, ctx, taskId);
    assertTypeRelevance(type, controlId, links.map((l) => l.entityType), prefix);
}

// ─── Reference validation (tenancy + membership) ───
//
// Prisma FK checks run BELOW row-level security, so a foreign id inserts
// cleanly and only surfaces later as a null relation — or, worse, as a
// 201-vs-FK-error oracle that leaks whether an id exists in another tenant.
// Every body-supplied id therefore gets resolved against ctx.tenantId here,
// before the write. Mirrors `finding.ts::validateFindingRefs`.

/**
 * TaskLink.entityType → the Prisma delegate that owns that entity.
 * `ACCOUNT` and `DEAL` are deliberately absent (Inflect Business P05.1a):
 * they are CRM's records, which this legacy usecase may not read, and only
 * CRM's own task writer attaches them. `PURCHASE_ORDER`, `STOCK_EXCEPTION` and
 * `REORDER_PROPOSAL` (P25.1), `EMPLOYMENT` (P22), `CLOSE_ITEM` (P18),
 * `PAYMENT_BATCH` (P21), `CUTOVER_ITEM` (P27) and `FILING_DUTY` (P30) are ERP's in the
 * same way.
 * A generic link request naming one is refused here (`INVALID_LINK_TYPE`) and
 * by the route's schema.
 */
const LINK_TARGET_MODEL = {
    CONTROL: 'control',
    FRAMEWORK_REQUIREMENT: 'frameworkRequirement',
    RISK: 'risk',
    ASSET: 'asset',
    POLICY: 'policy',
    EVIDENCE: 'evidence',
    FILE: 'fileRecord',
    AUDIT_PACK: 'auditPack',
    VENDOR: 'vendor',
    INCIDENT: 'incident',
} as const;

/**
 * The task as this caller may see it, or a 404. The row policies on `Task`
 * hide a module's task without the module and a task on a private record from
 * everybody but its reader, so a read keyed by a task id asks this first
 * wherever the rows it returns carry no such policy of their own.
 */
async function requireVisibleTask(db: PrismaTx, ctx: RequestContext, taskId: string) {
    const task = await db.task.findFirst({
        where: { id: taskId, tenantId: ctx.tenantId },
        select: { id: true, sourceModule: true, source: true },
    });
    if (!task) throw notFound('Task not found');
    return task;
}

/**
 * Assert the parent task exists IN THIS TENANT before writing a child row
 * (comment / watcher / link). Without it the child insert succeeds against a
 * foreign taskId and the FK-error-vs-201 difference leaks task existence.
 */
async function assertTaskInTenant(db: PrismaTx, ctx: RequestContext, taskId: string) {
    const task = await requireVisibleTask(db, ctx, taskId);
    refuseModuleTaskWrite([task]);
    return task;
}

/** Assert every supplied user id is an ACTIVE member of this tenant, and not a guest of its projects, who can open no task. */
async function assertActiveMembers(
    db: PrismaTx,
    ctx: RequestContext,
    userIds: Array<string | null | undefined>,
) {
    const ids = [...new Set(userIds.filter((x): x is string => Boolean(x)))];
    if (ids.length === 0) return;
    const members = await db.tenantMembership.findMany({
        where: { userId: { in: ids }, tenantId: ctx.tenantId, status: 'ACTIVE', role: { not: 'PROJECT_GUEST' } },
        select: { userId: true },
    });
    const ok = new Set(members.map((m) => m.userId));
    const bad = ids.find((id) => !ok.has(id));
    if (bad) {
        throw badRequest(
            'INVALID_USER',
            'User is not an active member of this tenant',
        );
    }
}

/**
 * #4278 — the reviewer must be able to SIGN OFF: their role can edit tasks
 * (see `task-reviewer-eligibility.ts`). A reviewer who cannot change status
 * leaves the task completable by nobody. Checked on every write that names a
 * reviewer — create and update; clearing one (`null`) is not checked. An
 * absent membership is left to `assertActiveMembers`, which runs first and
 * gives its own refusal. Existing tasks are not touched: the rule applies
 * when a reviewer is NAMED.
 */
async function assertReviewerCanSignOff(
    db: PrismaTx,
    ctx: RequestContext,
    reviewerUserId: string | null | undefined,
) {
    if (!reviewerUserId) return;
    const membership = await db.tenantMembership.findFirst({
        where: { tenantId: ctx.tenantId, userId: reviewerUserId, status: 'ACTIVE' },
        select: REVIEWER_ELIGIBILITY_SELECT,
    });
    if (membership && !memberCanSignOffTasks(membership)) {
        throw badRequest(REVIEWER_CANNOT_SIGN_OFF_MESSAGE, { reason: REVIEWER_CANNOT_SIGN_OFF });
    }
}

/**
 * Assert a direct FK reference (`Task.controlId` / `Task.findingId`) points
 * at a row in THIS tenant.
 *
 * Same reasoning as `assertLinkTargetInTenant`, for the scalar FKs rather
 * than the polymorphic link row: Prisma's FK constraint is checked below
 * RLS, so a foreign id satisfies the constraint and persists — surfacing
 * later as a null relation, and in the meantime acting as an existence
 * oracle for another tenant's ids.
 *
 * A null/undefined id is a no-op (clearing the reference is legitimate).
 */
async function assertRefInTenant(
    db: PrismaTx,
    ctx: RequestContext,
    model: 'control' | 'finding',
    id: string | null | undefined,
) {
    if (!id) return;
    const delegate = (db as unknown as Record<string, {
        findFirst: (a: unknown) => Promise<{ id: string } | null>;
    }>)[model];
    const found = await delegate.findFirst({
        where: { id, tenantId: ctx.tenantId },
        select: { id: true },
    });
    if (!found) {
        throw badRequest(
            'INVALID_REFERENCE',
            `Referenced ${model} not found or belongs to a different tenant`,
        );
    }
}

/**
 * Assert a TaskLink target exists in this tenant. TaskLink.entityId carries
 * no foreign key at all (prisma/schema/tasks.prisma), so this is the ONLY
 * thing standing between a link row and an arbitrary cross-tenant id.
 */
async function assertLinkTargetInTenant(
    db: PrismaTx,
    ctx: RequestContext,
    entityType: string,
    entityId: string,
) {
    const model = LINK_TARGET_MODEL[entityType as keyof typeof LINK_TARGET_MODEL];
    if (!model) throw badRequest('INVALID_LINK_TYPE', `Unsupported link entity type: ${entityType}`);
    const delegate = (db as unknown as Record<string, {
        findFirst: (a: unknown) => Promise<{ id: string } | null>;
    }>)[model];
    const found = await delegate.findFirst({
        where: { id: entityId, tenantId: ctx.tenantId },
        select: { id: true },
    });
    if (!found) {
        throw badRequest(
            'INVALID_LINK_TARGET',
            'Linked entity not found or belongs to a different tenant',
        );
    }
}

/**
 * Per-id outcome for a bulk mutation. `updateMany` reports only a count, so
 * a caller could not tell which of its ids actually changed — a payload
 * mixing live ids with stale/foreign ones looked identical to a full
 * success. Resolving the ids first also stops the audit loop emitting an
 * entry for rows that were never touched.
 */
function bulkResults(requested: string[], applied: Set<string>) {
    return {
        count: applied.size,
        results: requested.map((id) => ({
            id,
            status: applied.has(id) ? ('ok' as const) : ('not_found' as const),
        })),
    };
}

// ─── List / Get ───

export async function listTasks(
    ctx: RequestContext,
    filters: TaskFilters = {},
    options: { take?: number } = {},
) {
    assertCanReadTasks(ctx);
    return cachedListRead({
        ctx,
        entity: 'task',
        operation: 'list',
        // `take` must be in the cache key — bounded and unbounded
        // results have different shapes; sharing a key would let a
        // bounded SSR fetch poison the unbounded API GET cache.
        params: options.take ? { ...filters, _take: options.take } : filters,
        loader: () =>
            runInTenantContext(ctx, (db) =>
                TaskRepository.list(db, ctx, filters, options),
            ),
    });
}

/**
 * The list's "Deleted" view — ONLY soft-deleted tasks, honouring the
 * same toolbar filters as the live list.
 *
 * Admin-gated, matching `listAssetsWithDeleted` / `listRisksWithDeleted`:
 * a deleted row is recovery surface, and restore itself is admin-only
 * (`restoreEntity` asserts it), so listing is held to the same bar.
 *
 * Deliberately NOT routed through `cachedListRead`. The live list's
 * cache is versioned per entity and a restore bumps that version, but
 * mixing deleted reads into the same namespace would let a Deleted-view
 * payload serve a live-list key with the same filter params.
 */
export async function listTasksWithDeleted(
    ctx: RequestContext,
    filters: TaskFilters = {},
) {
    assertCanAdmin(ctx);
    assertCanReadTasks(ctx);
    return runInTenantContext(ctx, (db) =>
        TaskRepository.listDeleted(db, ctx, filters),
    );
}

export async function listTasksPaginated(ctx: RequestContext, params: TaskListParams) {
    assertCanReadTasks(ctx);
    return cachedListRead({
        ctx,
        entity: 'task',
        operation: 'listPaginated',
        params,
        loader: () =>
            runInTenantContext(ctx, (db) =>
                TaskRepository.listPaginated(db, ctx, params),
            ),
    });
}

export async function getTask(ctx: RequestContext, taskId: string) {
    assertCanReadTasks(ctx);
    return runInTenantContext(ctx, async (db) => {
        const task = await TaskRepository.getById(db, ctx, taskId);
        if (!task) throw notFound('Task not found');
        // #4278 — can the named reviewer actually sign this task off? A
        // reviewer whose role cannot edit tasks (named before the rule) or
        // who is no longer an active member leaves the task completable by
        // nobody. Existing tasks are NOT migrated; this flag lets the task
        // page say so where the reviewer is changed. `null` = no reviewer.
        let reviewerCanSignOff: boolean | null = null;
        if (task.reviewerUserId) {
            const membership = await db.tenantMembership.findFirst({
                where: { tenantId: ctx.tenantId, userId: task.reviewerUserId, status: 'ACTIVE' },
                select: REVIEWER_ELIGIBILITY_SELECT,
            });
            reviewerCanSignOff = membership ? memberCanSignOffTasks(membership) : false;
        }
        // Audit Coherence S8 (2026-05-24) — attach the derived SLA
        // status alongside the raw row. The service is pure (severity
        // + createdAt + currentStatus); no extra query, no schema
        // column. Frontend reads `sla.label` to render the breach
        // pill; auditors see triage vs resolve breach booleans.
        return {
            ...task,
            reviewerCanSignOff,
            sla: getSlaStatus(task.severity, task.createdAt, task.status),
            // Which company paper this is a round of (Inflect Business P38), so
            // the page can say what belongs on it. Null for any other task.
            companyPaper: parsePaperKey(task.createKey)?.paper ?? null,
        };
    });
}

/**
 * A task is every workspace's, but a control, a finding and the GRC task types
 * are not: refused by name in a workspace that reaches no GRC page
 * (`assertReachesPages`).
 */
async function assertTaskNamesNothingRefused(
    ctx: RequestContext,
    input: { type?: string; controlId?: string | null; findingId?: string | null },
): Promise<void> {
    await assertReachesPages(ctx, [
        input.type ? LEGACY_TASK_TYPE_PAGE[input.type] : null,
        input.controlId ? pageOfRecordKind('CONTROL') : null,
        input.findingId ? pageOfRecordKind('FINDING') : null,
    ]);
}

// ─── Create ───

interface CreateTaskInput {
    title: string;
    type?: string;
    description?: string | null;
    severity?: string;
    priority?: string;
    source?: string;
    dueAt?: string | null;
    assigneeUserId?: string | null;
    reviewerUserId?: string | null;
    controlId?: string | null;
    findingId?: string | null;
    metadataJson?: unknown;
}

/**
 * The floor the Fail cascade's remediation task takes instead of
 * `tasks.create` (#6035). Module-private: no caller outside this file can
 * obtain it, so only `createChecklistFailureTask` below selects that floor.
 */
const CHECKLIST_FAILURE_FLOOR: unique symbol = Symbol('checklist-failure-task');

/**
 * The product itself points the task at the record it is raised from, so the
 * caller is not asked for that record's permission. Module-private for the same
 * reason: only `createSourceRemediationTask` below selects it.
 */
const RAISED_FROM_SOURCE: unique symbol = Symbol('source-remediation-task');

/**
 * Create a task. A caller that points it at a record its completion will change
 * (a finding, a control's gap) needs that record's write permission too:
 * completing the task asks for nothing but the task keys.
 */
export async function createTask(
    ctx: RequestContext,
    input: CreateTaskInput,
    producer?: typeof CHECKLIST_FAILURE_FLOOR | typeof RAISED_FROM_SOURCE,
) {
    if (producer === CHECKLIST_FAILURE_FLOOR) assertCanDoAuditFieldwork(ctx);
    else assertCanCreateTask(ctx);
    if (producer === undefined) assertMaySetCompletionTargets(ctx, input);
    await assertTaskNamesNothingRefused(ctx, input);
    const result = await runInTenantContext(ctx, async (db) => {
        // Validate metadataJson on write
        if (input.metadataJson !== undefined) {
            input.metadataJson = validateTaskMetadata(input.metadataJson);
        }
        // Epic C.5 — sanitise free text at the USECASE layer, before it is
        // persisted (and, for `description`, before the field-encryption
        // middleware seals it). Comments and evidence notes already did this;
        // title/description did not, even though both reach PDF export,
        // audit-pack share links and any SDK consumer reading the row
        // verbatim — surfaces where render-time escaping does not help.
        input.title = sanitizePlainText(input.title);
        if (input.description != null) {
            input.description = sanitizePlainText(input.description);
        }
        // TP-2 (hole 2b) — segregation of duties at creation: reviewer ≠ assignee.
        assertReviewerIsNotAssignee(input.reviewerUserId, input.assigneeUserId);
        // Both user ids come from the request body and are stamped with
        // ctx.tenantId on write — resolve them against an ACTIVE membership
        // first so a foreign id cannot be persisted.
        await assertActiveMembers(db, ctx, [input.assigneeUserId, input.reviewerUserId]);
        await assertReviewerCanSignOff(db, ctx, input.reviewerUserId);
        // `controlId` / `findingId` are direct FKs written straight onto the
        // row. Prisma's FK check runs BELOW row-level security, so a foreign
        // id inserts cleanly and only shows up later as a null relation —
        // the same hole `assertLinkTargetInTenant` closes for TaskLink.
        // `controlId` has been reachable from the public create body all
        // along; `findingId` becomes reachable now that the schema stops
        // stripping it, so both are resolved against ctx.tenantId here.
        await assertRefInTenant(db, ctx, 'control', input.controlId);
        await assertRefInTenant(db, ctx, 'finding', input.findingId);

        const task = await TaskRepository.create(db, ctx, input);

        // Type-specific validation (deferred: allow creation, then check after links can be added)
        // For create, we validate immediately since controlId is already set
        const type = (input.type || 'TASK') as TaskType;
        if (type !== 'TASK' && type !== 'IMPROVEMENT') {
            // Only validate if controlId is required and not provided
            // Links can't exist yet at creation time, so we only enforce controlId here
            if (!input.controlId && (type === 'AUDIT_FINDING' || type === 'CONTROL_GAP' || type === 'INCIDENT')) {
                // Don't fail — allow creation; validation happens on status transitions
                // Store a warning in metadataJson
            }
        }

        await logEvent(db, ctx, {
            action: 'TASK_CREATED',
            entityType: 'Task',
            entityId: task.id,
            details: `Created task ${task.key}: ${task.title}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Task', operation: 'created', summary: 'TASK_CREATED' },
            metadata: { type: input.type, severity: input.severity, priority: input.priority },
        });

        await emitAutomationEvent(ctx, {
            event: 'TASK_CREATED',
            entityType: 'Task',
            entityId: task.id,
            actorUserId: ctx.userId,
            stableKey: task.id,
            data: {
                key: task.key,
                title: task.title,
                type: task.type,
                severity: task.severity,
                priority: task.priority,
                assigneeUserId: task.assigneeUserId,
                controlId: task.controlId,
            },
        });

        // Enqueue email to assignee if set
        if (input.assigneeUserId) {
            await enqueueTaskAssignedNotification(db, ctx, task.id, task.title, task.key, input.type || 'TASK', input.assigneeUserId, task.sourceModule);
        }

        return task;
    });
    // In-app TASK_DUE notification if the new task is already assigned
    // and due within a reminder window. Runs AFTER the task
    // transaction commits — see `emitTaskDueNotification`.
    await emitTaskDueNotification(ctx, result);
    // PR-A 2026-05-27 — also fire the in-app TASK_ASSIGNED bell.
    // Pre-PR-A, only the email path ran on create-with-assignee, so
    // the bell stayed silent until the task entered a due-window.
    if (result.assigneeUserId) {
        await emitTaskAssignedNotification(ctx, result);
    }
    await bumpEntityCacheVersion(ctx, 'task');
    return result;
}

/**
 * TP-2 (hole 2b) — segregation of duties: a task's reviewer may not also be
 * its assignee. Four eyes means two people; letting the doer sign off on their
 * own work makes the gate ceremonial. Enforced on every path that can bring the
 * two fields into agreement: create, update (reviewer side), and assign
 * (assignee side).
 *
 * There is no per-tenant "allow self-review" setting today, so this is
 * unconditional — see the implementation note. If one is ever added, this
 * helper is the single place to consult it.
 */

/**
 * The remediation task a FAILED audit checklist item opens (#6035), and
 * nothing else: type `AUDIT_FINDING`, source `AUDIT`, MEDIUM, linked to its
 * finding, UNASSIGNED (owner decision 2026-11-29), with no reviewer, control or
 * due date.
 *
 * Its floor is audit fieldwork, not `tasks.create`: the Auditor role records a
 * Fail through `audits.fieldwork` and may create no other task. Only the
 * checklist's Fail cascade (`usecases/audit.ts`) calls it, and a guard pins
 * that (`tests/guards/audit-fieldwork-floor-reach.test.ts`).
 */
export async function createChecklistFailureTask(ctx: RequestContext, input: {
    title: string;
    description: string;
    findingId: string;
    metadataJson: { findingId: string; auditId: string; checklistItemId: string };
}) {
    return createTask(
        ctx,
        {
            title: input.title,
            type: 'AUDIT_FINDING',
            description: input.description,
            severity: 'MEDIUM',
            source: 'AUDIT',
            findingId: input.findingId,
            metadataJson: input.metadataJson,
        },
        CHECKLIST_FAILURE_FLOOR,
    );
}

/**
 * The remediation task a producer raises from a record it has just found
 * failing or just created: a failed control test, a NIS2 gap's finding, an
 * auditor's message on a shared pack. The pointer is the product's, never the
 * caller's choice, so somebody who may run a test but not edit the control
 * still gets the task. `tests/guards/task-completion-target-producers.test.ts`
 * lists the callers.
 */
export async function createSourceRemediationTask(ctx: RequestContext, input: CreateTaskInput) {
    return createTask(ctx, input, RAISED_FROM_SOURCE);
}

export function assertReviewerIsNotAssignee(
    reviewerUserId: string | null | undefined,
    assigneeUserId: string | null | undefined,
): void {
    if (!reviewerUserId || !assigneeUserId) return;
    if (reviewerUserId === assigneeUserId) {
        throw badRequest(
            "A task's reviewer must be different from its assignee — the person doing the work cannot sign off on it.",
        );
    }
}

// ─── Update ───

export async function updateTask(ctx: RequestContext, taskId: string, patch: {
    title?: string;
    description?: string | null;
    type?: string;
    severity?: string;
    priority?: string;
    dueAt?: string | null;
    controlId?: string | null;
    reviewerUserId?: string | null;
    metadataJson?: unknown;
}) {
    assertCanWriteTasks(ctx);
    await assertTaskNamesNothingRefused(ctx, patch);
    // The before-values ride out of the transaction on its RETURN value (rather
    // than via closure mutation) so TypeScript can actually see them as
    // populated — a `let` assigned inside the callback stays narrowed to its
    // initializer at the post-commit read.
    const { task: result, beforeDueAt, beforeReviewerUserId } = await runInTenantContext(ctx, async (db) => {
        // A reviewer id arriving on the patch is body-supplied and stamped
        // with ctx.tenantId on write — resolve it against an ACTIVE
        // membership first (createTask does the same for assignee+reviewer).
        await assertActiveMembers(db, ctx, [patch.reviewerUserId]);
        await assertReviewerCanSignOff(db, ctx, patch.reviewerUserId);
        // Re-point of the control FK is body-supplied too — see the note on
        // `assertRefInTenant`. Only checked when the patch actually carries
        // the field, so an unrelated PATCH does not pay for a lookup.
        if (patch.controlId !== undefined) {
            await assertRefInTenant(db, ctx, 'control', patch.controlId);
        }
        // Epic C.5 — sanitise the same two free-text fields on edit; an
        // update path that skipped it would reopen exactly what create closes.
        if (patch.title !== undefined) patch.title = sanitizePlainText(patch.title);
        if (patch.description != null) {
            patch.description = sanitizePlainText(patch.description);
        }
        // Validate metadataJson on write
        if (patch.metadataJson !== undefined) {
            patch.metadataJson = validateTaskMetadata(patch.metadataJson);
        }

        // TP-2 (hole 2) — the reviewer field itself is part of the four-eyes
        // control, so changing it is gated too. Read the before-state.
        const existing = await TaskRepository.getById(db, ctx, taskId);
        if (!existing) throw notFound('Task not found');
        refuseModuleTaskWrite([existing]);
        const beforeDueAt = existing.dueAt;
        const beforeReviewerUserId = existing.reviewerUserId;

        if (patch.reviewerUserId !== undefined) {
            // (a) Once a task names a reviewer, only that reviewer (handing
            // off, stepping down) or an admin changes or clears it, whatever
            // its status. Every edge of the graph that leaves review leads
            // back to an active status, so a rule tied to the status would
            // hold only until the next status change. Naming the first
            // reviewer, and re-sending the current one, stay open to editors.
            const reviewerChanges = (patch.reviewerUserId || null) !== existing.reviewerUserId;
            const isReviewer = ctx.userId === existing.reviewerUserId;
            if (existing.reviewerUserId && reviewerChanges && !isReviewer && !ctx.permissions.canAdmin) {
                throw forbidden('Only the assigned reviewer or an admin can change or clear this task’s reviewer.');
            }

            // (b) SELF-REVIEW HOLE — segregation of duties: the doer cannot be
            // the sole sign-off. `assigneeUserId` is not part of this patch
            // shape, so the effective assignee is the stored one.
            assertReviewerIsNotAssignee(patch.reviewerUserId, existing.assigneeUserId);
        }

        // Type-relevance re-check on edit.
        //
        // `validateTypeRelevance` gates the RESOLVED/CLOSED transition: you
        // cannot close an AUDIT_FINDING / CONTROL_GAP / INCIDENT task
        // without a control or the right kind of link. But `type` and
        // `controlId` stayed editable AFTER the close with no re-check, so
        // a closed task could be edited into exactly the combination the
        // close would have rejected — the control is enforced once and
        // then editable out from under itself.
        //
        // Scoped to tasks that are ALREADY terminal, deliberately. Running
        // it on every type/controlId edit would also block the ordinary
        // staging order on an OPEN task (set the type, then attach the
        // link) and would contradict `createTask`, which permits creating
        // such a task unlinked precisely so the link can follow. On an
        // open task the close gate is still ahead of you; on a closed one
        // it is behind you, and this is the only thing left.
        const changesTypeRelevantFields =
            (patch.type !== undefined && patch.type !== existing.type) ||
            (patch.controlId !== undefined && patch.controlId !== existing.controlId);
        if (changesTypeRelevantFields && isTerminalStatus(existing.status)) {
            // Validate the POST-patch combination, not the stored one.
            await validateTypeRelevance(
                db,
                ctx,
                taskId,
                (patch.type ?? existing.type) as TaskType,
                patch.controlId !== undefined ? patch.controlId : existing.controlId,
            );
        }

        // Pointing the task at a record its completion will change asks for that
        // record's permission, judged on the task as this patch leaves it.
        assertMaySetCompletionTargets(
            ctx,
            {
                type: patch.type ?? existing.type,
                source: existing.source,
                controlId: patch.controlId !== undefined ? patch.controlId : existing.controlId,
                findingId: existing.findingId,
                metadataJson: patch.metadataJson !== undefined ? patch.metadataJson : existing.metadataJson,
            },
            existing,
        );

        const task = await TaskRepository.update(db, ctx, taskId, patch);
        if (!task) throw notFound('Task not found');
        // And again on the row as written: two edits at once can each change one
        // half of a pointer, and only the written row shows both.
        assertMaySetCompletionTargets(ctx, task, existing);
        await logEvent(db, ctx, {
            action: 'TASK_UPDATED',
            entityType: 'Task',
            entityId: taskId,
            details: 'Updated task fields',
            detailsJson: { category: 'entity_lifecycle', entityName: 'Task', operation: 'updated', summary: 'TASK_UPDATED' },
            metadata: patch,
        });
        return { task, beforeDueAt, beforeReviewerUserId };
    });
    // A rescheduled `dueAt` may move the task into a reminder window —
    // re-evaluate the in-app notification after the commit.
    await emitTaskDueNotification(ctx, result);

    // TP-2 — watcher fan-out on MATERIAL edits. Watchers were told about
    // comments, status moves and assignments but not about the two changes
    // that most often invalidate their plans: a due-date reschedule and a
    // reviewer reassignment. Cosmetic edits (title/description) stay silent on
    // purpose — a bell for every save trains people to ignore the bell.
    const dueChanged =
        patch.dueAt !== undefined &&
        (beforeDueAt?.getTime() ?? null) !== (result.dueAt?.getTime() ?? null);
    const reviewerChanged =
        patch.reviewerUserId !== undefined &&
        beforeReviewerUserId !== result.reviewerUserId;

    if (dueChanged || reviewerChanged) {
        const changes: string[] = [];
        if (dueChanged) {
            // Plain YYYY-MM-DD — this string goes into a stored notification
            // body read by many users, so it stays locale-free.
            const ymd = (d: Date) => d.toISOString().slice(0, 10);
            changes.push(watchDueDetail(beforeDueAt ? ymd(beforeDueAt) : null, result.dueAt ? ymd(result.dueAt) : null));
        }
        if (reviewerChanged) {
            changes.push(result.reviewerUserId ? WATCH_DETAIL.reviewerReassigned : WATCH_DETAIL.reviewerCleared);
        }
        await emitTaskWatcherActivity(
            ctx,
            taskId,
            'updated',
            // Discriminator keys the dedupe on WHAT changed to WHAT, so two
            // genuinely different reschedules don't collapse into one bell
            // while a retry of the same write still dedupes.
            `${beforeDueAt?.toISOString() ?? 'none'}->${result.dueAt?.toISOString() ?? 'none'}|${beforeReviewerUserId ?? 'none'}->${result.reviewerUserId ?? 'none'}`,
            changes.join(WATCH_DETAIL_SEPARATOR),
        );
    }

    await bumpEntityCacheVersion(ctx, 'task');
    return result;
}

// ─── Delete ───
//
// Hard delete. The Task model's child rows (TaskComment / TaskLink /
// TaskWatcher) all cascade via `onDelete: Cascade`, so removing the
// task row cleans up its comments, entity links, and watchers in one
// statement. Gated on write permission (same tier as edit) and audited.
/**
 * Bulk soft-delete tasks selected in the table action bar.
 *
 * ADMIN tier, matching `bulkDeleteRisk` / `bulkDeleteAsset` /
 * `control/mutations.bulkDelete` — a bulk destructive action is an admin
 * capability across every register, and tasks were the lone exception at the
 * write tier.
 *
 * The ROUTE now declares `admin.manage` too, so a refusal is audited rather
 * than thrown silently from here (#2117). This paragraph previously said the
 * route "stays on `tasks.edit` ... and the usecase makes the tier decision" —
 * false as of that change, and its comparison to the assets bulk-delete route
 * was already false before it: that route has declared `admin.manage` since
 * #2111. The usecase assert stays regardless, because it is what protects
 * non-HTTP callers.
 */
export async function bulkDeleteTask(ctx: RequestContext, taskIds: string[]) {
    assertCanAdmin(ctx);
    assertCanWriteTasks(ctx);
    const outcome = await runInTenantContext(ctx, async (db) => {
        const rows = await TaskRepository.listByIds(db, ctx, taskIds);
        // A payload where NOTHING resolves is a client error, not a
        // successful no-op — previously this returned {deleted: 0} and the
        // caller could not tell "already gone" from "wrong tenant/ids".
        if (rows.length === 0) throw notFound('No matching tasks found');
        refuseModuleTaskWrite(rows);

        const found = new Set(rows.map((r) => r.id));
        await db.task.deleteMany({ where: { id: { in: rows.map((r) => r.id) }, tenantId: ctx.tenantId } });

        // Audit rows stay SEQUENTIAL by design: they are hash-chained under a
        // per-tenant advisory lock, so emitting them concurrently would
        // corrupt the chain (same conclusion #1705 reached for controls).
        // What changed is that only ids that ACTUALLY resolved get an entry —
        // previously every requested id was audited even when the delete
        // matched fewer rows.
        for (const r of rows) {
            await logEvent(db, ctx, {
                action: 'SOFT_DELETE',
                entityType: 'Task',
                entityId: r.id,
                details: 'Task soft-deleted (bulk)',
                detailsJson: { category: 'entity_lifecycle', entityName: 'Task', operation: 'deleted', summary: 'Task soft-deleted' },
            });
        }

        // Per-id outcome so a partially-matching payload is legible to the
        // caller instead of collapsing into a bare count.
        return {
            deleted: rows.length,
            count: rows.length,
            results: taskIds.map((id) => ({
                id,
                status: found.has(id) ? ('deleted' as const) : ('not_found' as const),
            })),
        };
    });
    // Without this the cached list keeps serving deleted tasks for the TTL.
    await bumpEntityCacheVersion(ctx, 'task');
    return outcome;
}

export async function deleteTask(ctx: RequestContext, taskId: string) {
    // ADMIN, matching deleteRisk / deleteAsset / deleteEvidence / deleteControl
    // / deletePolicy. This was the only destructive verb in the codebase gated
    // below ADMIN.
    //
    // The gap was not merely inconsistent, it was BYPASSABLE: bulkDeleteTask
    // has always been assertCanAdmin (see below), so an EDITOR refused the
    // bulk delete could loop DELETE /tasks/{id} and reach the identical
    // outcome. A gate one call site can iterate around is not a gate.
    //
    // Task is soft-deleted, so rows survive — but the same EDITOR can neither
    // restore them (soft-delete-operations assertCanAdmin) nor list what they
    // removed (listTasksWithDeleted assertCanAdmin), so recovery means telling
    // an ADMIN which task keys went missing.
    assertCanAdmin(ctx);
    assertCanWriteTasks(ctx);
    const result = await runInTenantContext(ctx, async (db) => {
        const existing = await TaskRepository.getById(db, ctx, taskId);
        if (!existing) throw notFound('Task not found');
        refuseModuleTaskWrite([existing]);
        await db.task.delete({ where: { id: taskId } });
        await logEvent(db, ctx, {
            action: 'TASK_DELETED',
            entityType: 'Task',
            entityId: taskId,
            details: `Deleted task: ${existing.title}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Task', operation: 'deleted', summary: 'TASK_DELETED' },
            metadata: { title: existing.title, type: existing.type },
        });
        return { id: taskId };
    });
    await bumpEntityCacheVersion(ctx, 'task');
    return result;
}

/**
 * Reverse a soft-delete. `Task` is in `SOFT_DELETE_MODELS`, so
 * `deleteTask`'s `db.task.delete` is rewritten to set `deletedAt` —
 * the row survives and is restorable. Mirrors `restoreAsset` /
 * `restoreRisk` / `restorePolicy`: `restoreEntity` does the work
 * (including its own `assertCanAdmin` gate and the orphan
 * preconditions), then the list cache version is bumped so the
 * restored row reappears.
 */
export async function restoreTask(ctx: RequestContext, taskId: string) {
    assertCanWriteTasks(ctx);
    const result = await restoreEntity(ctx, 'Task', taskId);
    await bumpEntityCacheVersion(ctx, 'task');
    return result;
}

// ─── Status ───

/**
 * TP-2 reviewer sign-off gate — the four-eyes control, in ONE place.
 *
 * When a task carries a `reviewerUserId` it cannot be completed
 * (RESOLVED/CLOSED) directly from an active state: the close MUST pass
 * through IN_REVIEW and be driven by the reviewer. CANCELED is exempt
 * (cancelling is not completing), and RESOLVED→CLOSED bookkeeping is exempt
 * because the sign-off already happened on the IN_REVIEW→RESOLVED step
 * (`fromStatus` is already terminal there).
 *
 * Returns a violation message, or `null` when the transition is allowed.
 * BOTH the single-task and the BULK status paths call this — the gate is a
 * compliance control, and bulk is an admin convenience, not an escape hatch.
 */
export function checkReviewerSignOffGate(args: {
    reviewerUserId: string | null | undefined;
    fromStatus: string;
    toStatus: string;
    actorUserId: string;
}): { kind: 'needs_review' | 'wrong_actor'; message: string } | null {
    const { reviewerUserId, fromStatus, toStatus, actorUserId } = args;
    if (!reviewerUserId) return null;
    if (isTerminalStatus(fromStatus)) return null;
    if (toStatus !== 'RESOLVED' && toStatus !== 'CLOSED') return null;

    if (fromStatus !== 'IN_REVIEW') {
        const review = taskStatusDisplayName(REVIEW_TASK_STATUS);
        return {
            kind: 'needs_review',
            message: `This task has a reviewer, so it must be ${review} before it can be ${taskStatusDisplayName(toStatus).toLowerCase()}. Move it to ${review} for sign-off first.`,
        };
    }
    if (actorUserId !== reviewerUserId) {
        return {
            kind: 'wrong_actor',
            message: 'Only the assigned reviewer can sign off and complete this task.',
        };
    }
    return null;
}

// ─── The status-change sequence, in ONE place (single + bulk) ───
//
// `setTaskStatus` and `bulkSetTaskStatus` spelled the same sequence out
// twice and the copies drifted: the bulk path had silently lost the
// type-relevance gate, the automation emission and the watcher fan-out,
// so `POST /tasks/bulk/status {status:'CLOSED'}` closed an AUDIT_FINDING
// with no control and no CONTROL/FRAMEWORK_REQUIREMENT link, fired no
// TASK_STATUS_CHANGED automation event, and told no watcher.
//
// Both paths now call the three helpers below, so a step can only be
// added or removed for BOTH at once. The ORDER is the single-task
// path's — it was the complete one — and each edge is load-bearing:
//
//   pre-write:  transition gate → reviewer sign-off gate → resolution
//               required → type relevance. Relevance runs LAST because
//               it is the only gate that reads a second table; the
//               cheap in-memory refusals go first.
//
//   in-transaction, per task (applyTaskStatusPostWrite):
//     1. audit      — the audit row is the record of the change. It is
//                     hash-chained under a per-tenant advisory lock, so
//                     the sequence stays sequential per task. The audit
//                     PAYLOAD differs per path (`Bulk status changed…` +
//                     `bulk: true`), so it is passed in as a thunk while
//                     the ORDER stays owned here.
//     2. reconcile  — `reconcileTaskSource` re-reads the task and writes
//                     the SOURCE row (control / vulnerability / finding /
//                     …), auditing its own write. It therefore needs the
//                     post-write row and the same transaction: a
//                     reconciler failure rolls the status change back
//                     with it (see task-source-reconcile.ts).
//
//   Both in-transaction steps take the caller's `db`, so both really do
//   commit — or roll back — with the status write. A throw anywhere in
//   the transaction undoes the status write, the audit row AND the
//   reconciler's writes. It undoes NOTHING in the post-commit stage
//   below, which by construction only runs once the commit succeeded.
//
//   after commit, once per call (afterTaskStatusCommit):
//     3. automation — `emitAutomationEvent` takes no `db` and never
//                     could: it calls the module-singleton bus, which
//                     runs in-process subscribers and then hands the
//                     event to a dispatcher that ENQUEUES a BullMQ job,
//                     picked up by a worker on its own connection. The
//                     emission is therefore OUTSIDE this transaction
//                     however it is ordered, which is why it now runs
//                     after the commit rather than between steps 1 and 2
//                     where it used to sit. In-transaction it produced
//                     two real hazards: a reconciler failure rolled the
//                     status change back while the event had already
//                     been dispatched, and a worker racing the commit
//                     read the pre-change row with no audit row behind
//                     the event it was acting on. The price of moving it
//                     out is that a crash in the window between commit
//                     and emit drops the event — acceptable because the
//                     bus has no outbox and swallows both subscriber and
//                     dispatcher errors, so the emission was never
//                     guaranteed; a dropped event is strictly safer than
//                     a phantom one. Making it genuinely transactional
//                     needs a transactional outbox (write an outbox row
//                     on `db`, dispatch after commit) — a bus-level
//                     change, not something this helper can fake.
//     4. cache bump — only correct once the transaction committed; a
//                     bump inside the tx could publish a version for
//                     rows a rollback then discards.
//     5. watchers   — fire-and-forget bell fan-out in its OWN short
//                     transaction, deliberately last and outside the
//                     status transaction so a notification failure can
//                     never roll a committed status change back.

/** Statuses whose write must satisfy the type-relevance rule. */
const RELEVANCE_GATED_STATUSES = new Set(['RESOLVED', 'CLOSED']);

/** The fields the pre-write relevance gate needs, for one task. */
interface TaskRelevanceRow {
    id: string;
    type: string;
    controlId: string | null;
}

/**
 * Pre-write gate — apply the type-relevance rule to EVERY task the
 * status change is about to touch. No-ops for non-terminal targets.
 *
 * ONE read for the whole batch, never one per row. A row needs its
 * links read only when it is BOTH type-constrained (AUDIT_FINDING /
 * CONTROL_GAP / INCIDENT) AND has no `controlId`; those rows are
 * collected first and resolved in a single `taskId IN (…)` query, then
 * the rule is applied in memory. The naive shape — calling the
 * single-task `validateTypeRelevance` in the loop — was 200 sequential
 * `TaskLink` reads for a 200-task bulk close of link-qualified tasks,
 * and the D1 (no-read-in-a-loop) guardrail could not see it because
 * the read sat one call deeper than the loop.
 *
 * The refusal is identical to the single-task path's, message for
 * message: both end in `assertTypeRelevance`.
 */
async function assertTypeRelevanceForStatus(
    db: PrismaTx,
    ctx: RequestContext,
    toStatus: string,
    rows: TaskRelevanceRow[],
    describeTask?: (taskId: string) => string,
): Promise<void> {
    if (!RELEVANCE_GATED_STATUSES.has(toStatus)) return;

    const needLinks = rows.filter((r) => needsLinkLookup(r.type as TaskType, r.controlId));
    const linkTypesByTask = new Map<string, string[]>();
    if (needLinks.length > 0) {
        const links = await TaskLinkRepository.listByTaskIds(
            db,
            ctx,
            needLinks.map((r) => r.id),
        );
        for (const link of links) {
            const bucket = linkTypesByTask.get(link.taskId);
            if (bucket) bucket.push(link.entityType);
            else linkTypesByTask.set(link.taskId, [link.entityType]);
        }
    }

    for (const row of rows) {
        assertTypeRelevance(
            row.type as TaskType,
            row.controlId,
            linkTypesByTask.get(row.id) ?? [],
            describeTask ? describeTask(row.id) : '',
        );
    }
}

/** One validated status change, as the shared sequence sees it. */
interface TaskStatusChange {
    taskId: string;
    fromStatus: string;
    toStatus: string;
    resolution: string | null;
    /**
     * The task's reviewer at the moment of the transition — read by the
     * post-commit review-request bell (B2-4). Both paths already hold it:
     * the single path from its pre-fetch, the bulk path from the batched
     * `listByIds` read the sign-off gate needs anyway. Carrying it here
     * rather than re-reading keeps the bell free of extra queries.
     */
    reviewerUserId: string | null;
}

/**
 * IN-TRANSACTION post-write sequence: audit → reconcile. Both take the
 * caller's `db`, so both commit — or roll back — with the status write.
 * The automation emission is NOT here: it has no `db` to take and runs
 * post-commit instead (see the rationale above). See also the ordering
 * rationale above.
 */
async function applyTaskStatusPostWrite(
    db: PrismaTx,
    ctx: RequestContext,
    change: TaskStatusChange,
    writeAudit: () => Promise<unknown>,
): Promise<void> {
    await writeAudit();
    await reconcileTaskSource(db, ctx, change.taskId, change.toStatus, change.fromStatus);
}

/**
 * POST-COMMIT sequence: the automation emission for every changed task,
 * then the cache bump, then the watcher bell fan-out, then the reviewer
 * review-request bell. None of it is in the status transaction, and none
 * of it runs at all if that transaction threw. The bells are batched —
 * one transaction and two reads for the whole set, not one round trip
 * per task.
 */
async function afterTaskStatusCommit(
    ctx: RequestContext,
    changes: TaskStatusChange[],
): Promise<void> {
    for (const change of changes) {
        await emitAutomationEvent(ctx, {
            event: 'TASK_STATUS_CHANGED',
            entityType: 'Task',
            entityId: change.taskId,
            actorUserId: ctx.userId,
            stableKey: `${change.taskId}:${change.fromStatus}:${change.toStatus}`,
            data: {
                fromStatus: change.fromStatus,
                toStatus: change.toStatus,
                resolution: change.resolution,
            },
        });
    }
    await bumpEntityCacheVersion(ctx, 'task');
    await emitTaskWatcherActivityBatch(
        ctx,
        changes.map((c) => ({
            taskId: c.taskId,
            kind: 'status_changed' as const,
            discriminator: `${c.fromStatus}->${c.toStatus}`,
            detail: watchStatusDetail(c.fromStatus, c.toStatus),
        })),
    );
    await emitTaskReviewRequestedNotifications(ctx, changes);
}

/**
 * B2-4 — tell the reviewer their sign-off is what the task is now
 * waiting on.
 *
 * `checkReviewerSignOffGate` means a reviewer-gated task can only be
 * completed by the one named reviewer. Nothing told that person the work
 * existed: watcher fan-out reaches TaskWatcher rows only, and nothing
 * auto-subscribes a reviewer. So the gate created work that was
 * discoverable by luck.
 *
 * Fires on the transition INTO IN_REVIEW, from either status path (this
 * runs inside the shared post-commit sequence, so a step can't exist for
 * one path and not the other). Post-commit and fire-and-forget for the
 * same reason as every other bell here: a notification failure must not
 * roll a committed status change back, and a rollback must not leave a
 * bell pointing at a transition that never happened.
 *
 * The actor is excluded — a reviewer who moves the task into review
 * themselves already knows. Everyone else gets nothing: this is a
 * point-to-point message to one person, not a fan-out.
 */
async function emitTaskReviewRequestedNotifications(
    ctx: RequestContext,
    changes: TaskStatusChange[],
): Promise<void> {
    if (!ctx.tenantSlug) return;
    const tenantSlug = ctx.tenantSlug;
    const pending: Array<{ taskId: string; reviewerUserId: string }> = [];
    for (const change of changes) {
        const reviewerUserId = change.reviewerUserId;
        if (change.toStatus !== REVIEW_TASK_STATUS) continue;
        if (!reviewerUserId || reviewerUserId === ctx.userId) continue;
        pending.push({ taskId: change.taskId, reviewerUserId });
    }
    if (pending.length === 0) return;

    const taskIds = [...new Set(pending.map((c) => c.taskId))];
    try {
        await runInTenantContext(ctx, async (db) => {
            // ONE read for the batch — the notification body needs the
            // title/key, which the status paths don't carry. Bounded by
            // the caller's batch (see `TaskRepository.listByIds`).
            const tasks = await db.task.findMany({ // guardrail-allow: unbounded
                where: { id: { in: taskIds }, tenantId: ctx.tenantId },
                select: { id: true, tenantId: true, title: true, key: true, sourceModule: true },
            });
            const taskById = new Map(tasks.map((t) => [t.id, t]));
            for (const { taskId, reviewerUserId } of pending) {
                const task = taskById.get(taskId);
                if (!task) continue;
                await createAssignmentNotification(db, 'TASK_REVIEW_REQUESTED', {
                    tenantId: task.tenantId,
                    assigneeUserId: reviewerUserId,
                    entityId: task.id,
                    entityLabel: task.title,
                    entityKey: task.key,
                    tenantSlug,
                    sourceModule: task.sourceModule,
                });
            }
        });
    } catch (err) {
        logger.warn('failed to notify task reviewer', {
            component: 'notifications',
            taskIds,
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

export async function setTaskStatus(ctx: RequestContext, taskId: string, status: string, resolution?: string | null) {
    assertCanWriteTasks(ctx);
    let changes: TaskStatusChange[] = [];
    const result = await runInTenantContext(ctx, async (db) => {
        // Pre-fetch once so we can both validate + capture fromStatus
        // for the automation event.
        const existing = await TaskRepository.getById(db, ctx, taskId);
        if (!existing) throw notFound('Task not found');
        refuseModuleTaskWrite([existing]);
        const fromStatus = existing.status;

        // Audit Coherence S8 (2026-05-24) — state-machine gate runs
        // BEFORE the type-relevance check. Catches no-op + illegal
        // shapes (e.g. CLOSED → OPEN re-open, CANCELED → IN_PROGRESS,
        // OPEN → CLOSED skipping RESOLVED) so the only paths that
        // reach the repository write are documented transitions.
        const transitionErr = checkTaskTransition(fromStatus, status);
        if (transitionErr) throw badRequest(formatTransitionError(transitionErr));

        // TP-2 — reviewer sign-off gate (shared with the bulk path).
        const gateViolation = checkReviewerSignOffGate({
            reviewerUserId: existing.reviewerUserId,
            fromStatus,
            toStatus: status,
            actorUserId: ctx.userId,
        });
        if (gateViolation) {
            throw gateViolation.kind === 'wrong_actor'
                ? forbidden(gateViolation.message)
                : badRequest(gateViolation.message);
        }

        // Audit Coherence S8 — every terminal write requires a non-
        // empty `resolution` text. The auditor reads it from the
        // audit-log row + the task body; "closed without why" was
        // a recurring SOC 2 review finding.
        if (isTerminalStatus(status)) {
            const trimmed = (resolution ?? '').trim();
            if (!trimmed) {
                throw badRequest(
                    `A resolution is required when moving a task to ${taskStatusDisplayName(status)}.`,
                );
            }
            resolution = trimmed;
        }

        // Shared with the bulk path — see `assertTypeRelevanceForStatus`.
        await assertTypeRelevanceForStatus(db, ctx, status, [
            { id: taskId, type: existing.type, controlId: existing.controlId },
        ]);

        const task = await TaskRepository.setStatus(db, ctx, taskId, status, resolution);
        if (!task) throw notFound('Task not found');
        changes = [{
            taskId,
            fromStatus,
            toStatus: status,
            resolution: resolution ?? null,
            reviewerUserId: existing.reviewerUserId ?? null,
        }];
        // Audit → source reconciliation, in that order, on this
        // transaction (the automation emission is post-commit — see the
        // sequence comment above). The payload below is the only part
        // that differs from the bulk path; the sequence itself is shared.
        await applyTaskStatusPostWrite(db, ctx, changes[0], () =>
            logEvent(db, ctx, {
                action: 'TASK_STATUS_CHANGED',
                entityType: 'Task',
                entityId: taskId,
                details: `Status changed to ${status}`,
                // Audit Coherence S8 — write the REAL fromStatus + toStatus.
                // Pre-S8 these were hardcoded to (null, 'TASK_STATUS_CHANGED')
                // which left the audit row useless for "did this row pass
                // through TRIAGED?" queries that auditors regularly run.
                detailsJson: {
                    category: 'status_change',
                    entityName: 'Task',
                    fromStatus,
                    toStatus: status,
                },
                metadata: { status, resolution },
            }),
        );
        return task;
    });
    await afterTaskStatusCommit(ctx, changes);
    return result;
}

// ─── Assign ───

export async function assignTask(ctx: RequestContext, taskId: string, assigneeUserId: string | null) {
    assertCanAssignTasks(ctx);
    const result = await runInTenantContext(ctx, async (db) => {
        // The assignee id is body-supplied and stamped with ctx.tenantId on
        // write; resolve it against an ACTIVE membership first.
        await assertActiveMembers(db, ctx, [assigneeUserId]);
        const existing = await TaskRepository.getById(db, ctx, taskId);
        if (!existing) throw notFound('Task not found');
        refuseModuleTaskWrite([existing]);
        // TP-2 (hole 2b) — SoD from the assignee side: assigning the task to the
        // person who is already its reviewer would collapse four eyes into two
        // just as surely as setting reviewer = assignee does.
        if (assigneeUserId) {
            assertReviewerIsNotAssignee(existing.reviewerUserId, assigneeUserId);
        }

        const task = await TaskRepository.assign(db, ctx, taskId, assigneeUserId);
        if (!task) throw notFound('Task not found');
        await logEvent(db, ctx, {
            action: 'TASK_ASSIGNED',
            entityType: 'Task',
            entityId: taskId,
            details: assigneeUserId ? `Assigned to ${assigneeUserId}` : 'Unassigned',
            detailsJson: { category: 'custom', event: 'task_assigned' },
            metadata: { assigneeUserId },
        });

        // Enqueue email to new assignee
        if (assigneeUserId) {
            await enqueueTaskAssignedNotification(db, ctx, taskId, task.title, task.key, task.type, assigneeUserId, task.sourceModule);
        }
        return task;
    });
    // In-app TASK_DUE notification for the new assignee if the task
    // is due within a reminder window — after the commit.
    await emitTaskDueNotification(ctx, result);
    // PR-A 2026-05-27 — in-app TASK_ASSIGNED bell notification.
    // Mirrors the email path that's already wired in
    // `enqueueTaskAssignedNotification` above; this one routes the
    // alert to the notification bell so the assignee sees it
    // without waiting for the daily digest.
    if (result.assigneeUserId) {
        await emitTaskAssignedNotification(ctx, result);
    }
    await bumpEntityCacheVersion(ctx, 'task');
    // TP-2 — notify watchers of the (re)assignment (bell). The assignee
    // gets their own TASK_ASSIGNED bell above; watchers get the activity
    // feed entry. Actor-exclusion in the helper avoids self-notifying.
    await emitTaskWatcherActivity(
        ctx,
        taskId,
        'assigned',
        assigneeUserId ?? 'unassigned',
        assigneeUserId ? WATCH_DETAIL.reassigned : WATCH_DETAIL.unassigned,
    );
    return result;
}

/**
 * Who a TASK_ASSIGNED email goes to and who it says sent it, or `null`
 * when there is nobody to mail.
 *
 * The assignee is resolved THROUGH an active membership of this tenant.
 * `User` carries no RLS policy, so a bare `user.findUnique` is a global
 * lookup: a foreign user id would resolve and then be emailed the task
 * title, key and tenant slug. That is both a cross-tenant disclosure and a
 * user-id existence oracle (mail sent vs not). Joining through
 * TenantMembership makes the notification reachable only for someone who
 * is genuinely in this tenant, and the role term only for someone who may open
 * the task.
 */
async function resolveTaskAssignmentEmailParties(
    db: PrismaTx,
    ctx: RequestContext,
    assigneeUserId: string,
): Promise<{ toEmail: string; assigneeName: string; assignerName?: string } | null> {
    const membership = await db.tenantMembership.findFirst({
        where: {
            userId: assigneeUserId,
            tenantId: ctx.tenantId,
            status: 'ACTIVE',
            role: { notIn: [...CONFINED_ROLES] },
        },
        select: { user: { select: { email: true, name: true } } },
    });
    const assignee = membership?.user;
    if (!assignee?.email) return null;

    const assigner = await db.user.findUnique({
        where: { id: ctx.userId },
        select: { name: true },
    });
    return {
        toEmail: assignee.email,
        assigneeName: assignee.name || assignee.email,
        assignerName: assigner?.name || undefined,
    };
}

/** Look up assignee email and enqueue TASK_ASSIGNED notification */
async function enqueueTaskAssignedNotification(
    db: PrismaTx,
    ctx: RequestContext,
    taskId: string,
    taskTitle: string,
    taskKey: string | null | undefined,
    taskType: string,
    assigneeUserId: string,
    sourceModule: GrantedModuleId | null,
): Promise<void> {
    try {
        const parties = await resolveTaskAssignmentEmailParties(db, ctx, assigneeUserId);
        if (!parties) return;

        await enqueueEmail(db, {
            tenantId: ctx.tenantId,
            type: 'TASK_ASSIGNED',
            toEmail: parties.toEmail,
            entityId: taskId,
            requestId: ctx.requestId,
            // A module's task: sent only while the workspace still holds it (P02.H).
            ...(sourceModule ? { sourceModules: [sourceModule] } : {}),
            payload: {
                taskTitle,
                taskKey,
                taskType,
                assigneeName: parties.assigneeName,
                assignerName: parties.assignerName,
                tenantSlug: ctx.tenantSlug || '',
            },
        });
    } catch (err) {
        // Fire-and-forget — never break the task operation
        logger.warn('failed to enqueue task assignment email', { component: 'notifications' });
    }
}

/** A task a bulk Assign newly handed to its assignee, as the notifications need it. */
interface NewlyAssignedTask {
    id: string;
    title: string;
    key: string | null;
    type: string;
    /** The module the task belongs to, or null for the legacy product's (P02.H). */
    sourceModule: GrantedModuleId | null;
}

/**
 * #4278 — the email half of bulk Assign's notifications: ONE email to the
 * assignee for everything the action newly handed them. Exactly one task
 * goes out as the ordinary TASK_ASSIGNED email — same template, same
 * per-(task, day) dedupe key as the single-task path, so the two paths
 * collapse into one mail. Two or more go out as the digest, deduped per
 * (task set, day): a repeat of the same bulk action the same day sends
 * nothing new, a different set sends its own digest.
 *
 * Inside the caller's transaction, like the single-task email (the outbox
 * row commits with the assignment), and fire-and-forget like it.
 */
async function enqueueBulkTaskAssignedNotification(
    db: PrismaTx,
    ctx: RequestContext,
    assigneeUserId: string,
    tasks: NewlyAssignedTask[],
): Promise<void> {
    if (tasks.length === 0) return;
    if (tasks.length === 1) {
        const [task] = tasks;
        await enqueueTaskAssignedNotification(db, ctx, task.id, task.title, task.key, task.type, assigneeUserId, task.sourceModule);
        return;
    }
    try {
        const parties = await resolveTaskAssignmentEmailParties(db, ctx, assigneeUserId);
        if (!parties) return;

        const taskSet = createHash('sha256')
            .update([...tasks.map((t) => t.id)].sort().join(','))
            .digest('hex')
            .slice(0, 32);
        await enqueueEmail(db, {
            tenantId: ctx.tenantId,
            type: 'TASK_ASSIGNED',
            toEmail: parties.toEmail,
            entityId: `bulk-assign:${taskSet}`,
            requestId: ctx.requestId,
            // Every module the set's tasks belong to: sent only while the
            // workspace still holds all of them (P02.H).
            sourceModules: tasks.flatMap((t) => (t.sourceModule ? [t.sourceModule] : [])),
            payload: {
                tasks: tasks.map((t) => ({ taskTitle: t.title, taskKey: t.key, taskType: t.type })),
                assigneeName: parties.assigneeName,
                assignerName: parties.assignerName,
                tenantSlug: ctx.tenantSlug || '',
            },
        });
    } catch (err) {
        logger.warn('failed to enqueue bulk task assignment email', { component: 'notifications' });
    }
}

/**
 * Fire the in-app `TASK_DUE` notification the moment a task is
 * created / rescheduled / assigned, so a near-term deadline reaches
 * the notification bell immediately — instead of waiting on the
 * daily 08:00 `task-due-notification` cron (which also depends on
 * the scheduler having registered the repeatable).
 *
 * Runs AFTER the task's own transaction has committed, in its own
 * short `runInTenantContext` transaction. It must NOT share the
 * caller's transaction:
 *   - A notification write must never roll back the task write — the
 *     task is the user's intent; the notification is a side effect.
 *   - `createTaskDueNotification` is idempotent via `ON CONFLICT DO
 *     NOTHING` (it shares the cron's `dedupeKey`), but isolating it
 *     in its own transaction also keeps any genuine DB error off the
 *     task transaction entirely.
 * Fully fire-and-forget — any failure is logged and swallowed.
 */
async function emitTaskDueNotification(
    ctx: RequestContext,
    task: {
        id: string;
        tenantId: string;
        title: string;
        key: string | null;
        dueAt: Date | null;
        assigneeUserId: string | null;
        sourceModule?: GrantedModuleId | null;
    },
): Promise<void> {
    if (!task.assigneeUserId || !task.dueAt || !ctx.tenantSlug) return;
    // Hoist the narrowed values — the closure below would otherwise
    // see the wider nullable property types.
    const tenantSlug = ctx.tenantSlug;
    const assigneeUserId = task.assigneeUserId;
    const dueAt = task.dueAt;
    try {
        await runInTenantContext(ctx, (db) =>
            createTaskDueNotification(
                db,
                {
                    id: task.id,
                    tenantId: task.tenantId,
                    tenantSlug,
                    title: task.title,
                    key: task.key,
                    dueAt,
                    assigneeUserId,
                    sourceModule: task.sourceModule,
                },
                new Date(),
                // Classify in the same zone as the daily cron so the
                // event-driven and steady-state paths agree on the
                // window + dedupeKey for a task due near local midnight.
                env.NOTIFICATIONS_TZ,
            ),
        );
    } catch (err) {
        logger.warn('failed to create task-due notification', {
            component: 'notifications',
            taskId: task.id,
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

/**
 * PR-A 2026-05-27 — in-app `TASK_ASSIGNED` bell notification.
 *
 * Pre-PR-A only the email path fired (`enqueueTaskAssignedNotification`
 * → `NotificationOutbox`), so the assignee saw the alert in their
 * inbox but never on the notification bell. This sibling routes the
 * same trigger into the `Notification` table.
 *
 * Same fire-and-forget posture as `emitTaskDueNotification`:
 *   - Runs AFTER the task transaction commits.
 *   - Its own short `runInTenantContext` — a notification write
 *     must never roll back the task.
 *   - `createAssignmentNotification` is idempotent via the
 *     `(tenantId, TASK_ASSIGNED, taskId, userId, date)` dedupeKey
 *     so a rapid sequence of assign-toggles within one day
 *     collapses to a single bell entry.
 */
async function emitTaskAssignedNotification(
    ctx: RequestContext,
    task: {
        id: string;
        tenantId: string;
        title: string;
        key: string | null;
        assigneeUserId: string | null;
        sourceModule?: GrantedModuleId | null;
    },
): Promise<void> {
    if (!task.assigneeUserId || !ctx.tenantSlug) return;
    await emitTaskAssignedNotifications(ctx, task.assigneeUserId, [task]);
}

/**
 * The bell for each of `tasks`, now `assigneeUserId`'s — one TASK_ASSIGNED
 * notification per task, through `createAssignmentNotification` (its
 * per-(task, user, day) dedupe key and its `publishNotificationEvent` push).
 * Bulk Assign calls it with every task it newly assigned (#4278); the
 * single-task path with one. ONE transaction for the set, after the
 * assignment committed, fire-and-forget — the same posture as the single
 * bell, so a notification failure never touches the assignment.
 */
async function emitTaskAssignedNotifications(
    ctx: RequestContext,
    assigneeUserId: string,
    tasks: Array<{ id: string; title: string; key: string | null; sourceModule?: GrantedModuleId | null }>,
): Promise<void> {
    if (tasks.length === 0 || !ctx.tenantSlug) return;
    const tenantSlug = ctx.tenantSlug;
    try {
        await runInTenantContext(ctx, async (db) => {
            for (const task of tasks) {
                await createAssignmentNotification(db, 'TASK_ASSIGNED', {
                    tenantId: ctx.tenantId,
                    assigneeUserId,
                    entityId: task.id,
                    entityLabel: task.title,
                    entityKey: task.key,
                    tenantSlug,
                    sourceModule: task.sourceModule,
                });
            }
        });
    } catch (err) {
        logger.warn('failed to create task-assigned notification', {
            component: 'notifications',
            taskIds: tasks.map((t) => t.id),
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

/**
 * TP-2 — fan a task activity out to its WATCHERS' notification bells.
 *
 * Loads the task title/key + watcher set itself (only needs the taskId),
 * so all three call sites (comment-add, status-change, assign) share one
 * shape. Excludes the actor — you are never notified of your own action —
 * and anybody who is not an ACTIVE member: leaving keeps the watch row, and
 * the row says what they watched, not that they may still be told about it.
 * Same fire-and-forget posture as the assignee emitters: runs AFTER the
 * task write commits, in its own short transaction, and swallows errors
 * so a notification failure never surfaces to the task operation.
 */
async function emitTaskWatcherActivity(
    ctx: RequestContext,
    taskId: string,
    kind: WatcherActivityKind,
    discriminator: string,
    detail: string,
): Promise<void> {
    await emitTaskWatcherActivityBatch(ctx, [{ taskId, kind, discriminator, detail }]);
}

/** One watcher fan-out, for `emitTaskWatcherActivityBatch`. */
interface TaskWatcherActivityInput {
    taskId: string;
    kind: WatcherActivityKind;
    discriminator: string;
    detail: string;
}

/**
 * Batched form of the fan-out above: ONE transaction and THREE reads for
 * the whole set, whatever its size. The bulk status path fans out to
 * every task it changed, so a per-task transaction here would be a
 * round trip per row; the reads are hoisted out of the loop (only the
 * `createWatcherNotifications` WRITE stays inside it).
 */
async function emitTaskWatcherActivityBatch(
    ctx: RequestContext,
    activities: TaskWatcherActivityInput[],
): Promise<void> {
    if (!ctx.tenantSlug || activities.length === 0) return;
    const tenantSlug = ctx.tenantSlug;
    const taskIds = [...new Set(activities.map((a) => a.taskId))];
    try {
        await runInTenantContext(ctx, async (db) => {
            // Bounded by the caller's batch, which is bounded by the
            // request payload (see `TaskRepository.listByIds`).
            const tasks = await db.task.findMany({ // guardrail-allow: unbounded
                where: { id: { in: taskIds }, tenantId: ctx.tenantId },
                select: { id: true, tenantId: true, title: true, key: true, sourceModule: true },
            });
            const taskById = new Map(tasks.map((t) => [t.id, t]));

            const watchers = await db.taskWatcher.findMany({ // guardrail-allow: unbounded
                where: { taskId: { in: taskIds }, tenantId: ctx.tenantId },
                select: { taskId: true, userId: true },
            });
            const active = new Set(
                (
                    await db.tenantMembership.findMany({
                        where: {
                            tenantId: ctx.tenantId,
                            status: 'ACTIVE',
                            role: { notIn: [...CONFINED_ROLES] },
                            userId: { in: [...new Set(watchers.map((w) => w.userId))] },
                        },
                        select: { userId: true },
                    })
                ).map((m) => m.userId),
            );
            const targetsByTask = new Map<string, string[]>();
            for (const w of watchers) {
                // You are never notified of your own action.
                if (w.userId === ctx.userId || !active.has(w.userId)) continue;
                const list = targetsByTask.get(w.taskId);
                if (list) list.push(w.userId);
                else targetsByTask.set(w.taskId, [w.userId]);
            }

            for (const activity of activities) {
                const task = taskById.get(activity.taskId);
                if (!task) continue;
                const targets = targetsByTask.get(activity.taskId);
                if (!targets || targets.length === 0) continue;
                await createWatcherNotifications(db, targets, {
                    tenantId: task.tenantId,
                    tenantSlug,
                    taskId: task.id,
                    taskKey: task.key,
                    taskTitle: task.title,
                    kind: activity.kind,
                    discriminator: activity.discriminator,
                    detail: activity.detail,
                    sourceModule: task.sourceModule,
                });
            }
        });
    } catch (err) {
        logger.warn('failed to notify task watchers', {
            component: 'notifications',
            taskIds,
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

// ─── Links ───

export async function listTaskLinks(ctx: RequestContext, taskId: string) {
    assertCanReadTasks(ctx);
    // TP-4 — resolve each link's entity name + detail path so the UI
    // renders a real link instead of a raw cuid. Bounded, no N+1.
    return runInTenantContext(ctx, (db) => TaskLinkRepository.listByTaskResolved(db, ctx, taskId));
}

export async function addTaskLink(ctx: RequestContext, taskId: string, entityType: string, entityId: string, relation?: string) {
    assertCanWriteTasks(ctx);
    await assertHoldsRecordKind(ctx, entityType);
    const result = await runInTenantContext(ctx, async (db) => {
        const task = await assertTaskInTenant(db, ctx, taskId);
        await assertLinkTargetInTenant(db, ctx, entityType, entityId);
        assertMayLinkCompletionTarget(ctx, task, entityType);
        if (entityType === 'EVIDENCE') await assertLinkedPaperEvidenceNamesNobody(db, ctx, taskId, entityId);
        const link = await TaskLinkRepository.link(db, ctx, taskId, entityType, entityId, relation);
        await logEvent(db, ctx, {
            action: 'TASK_LINKED',
            entityType: 'Task',
            entityId: taskId,
            details: `Linked to ${entityType} ${entityId}`,
            detailsJson: { category: 'relationship', operation: 'linked', sourceEntity: 'Task' },
            metadata: { entityType, entityId, relation },
        });
        return link;
    });
    await bumpEntityCacheVersion(ctx, 'task');
    return result;
}

/**
 * Remove one cross-entity link from a task.
 *
 * Scoped to the owning `taskId` — previously only the link id was used, so
 * any link in the tenant could be deleted via any task's URL. The audit row
 * is written against the TASK, not the link: the activity feed filters
 * `entityId = taskId` (see `getTaskActivity`), so auditing the link id made
 * unlinks invisible in the feed of the task they happened to.
 */
export async function removeTaskLink(
    ctx: RequestContext,
    taskId: string,
    linkId: string,
) {
    assertCanWriteTasks(ctx);
    const outcome = await runInTenantContext(ctx, async (db) => {
        await assertTaskInTenant(db, ctx, taskId);
        const result = await TaskLinkRepository.unlink(db, ctx, taskId, linkId);
        if (!result) throw notFound('Task link not found');
        await logEvent(db, ctx, {
            action: 'TASK_UNLINKED',
            entityType: 'Task',
            entityId: taskId,
            details: 'Removed task link',
            detailsJson: {
                category: 'relationship',
                operation: 'unlinked',
                sourceEntity: 'Task',
                linkId,
            },
        });
        return result;
    });
    await bumpEntityCacheVersion(ctx, 'task');
    return outcome;
}

// ─── Evidence ───
//
// Task evidence mirrors the control Evidence tab. A task attaches
// Evidence entities directly via `Evidence.taskId` (no separate link
// table — unlike controls, which carry a ControlEvidenceLink bridge).
// The shared <EvidenceSubTable> renders the `{ links, evidence }`
// payload identically; for tasks `links` is always empty.

/**
 * Task Evidence tab payload — same `{ links, evidence }` shape the
 * control Evidence tab returns, so the shared sub-table can render it
 * unchanged.
 */
export async function getTaskEvidenceTab(ctx: RequestContext, taskId: string) {
    assertCanReadTasks(ctx);
    assertCanReadEvidence(ctx);
    return runInTenantContext(ctx, async (db) => {
        await requireVisibleTask(db, ctx, taskId);
        const evidence = await db.evidence.findMany({
            where: { taskId, tenantId: ctx.tenantId, deletedAt: null },
            orderBy: { createdAt: 'desc' },
        });
        return { links: [], evidence };
    });
}

/**
 * Attach a URL as evidence on a task — mirrors the control "+ Evidence"
 * URL path. Creates a LINK-type Evidence row pointing at the task. File
 * uploads go through `/evidence/uploads` (uploadEvidenceFile) with a
 * `taskId`, exactly like controls.
 */
export async function linkTaskEvidence(
    ctx: RequestContext,
    taskId: string,
    data: { url: string; note?: string | null },
) {
    assertCanWriteTasks(ctx);
    await assertHoldsRecordKind(ctx, 'EVIDENCE');
    // The URL becomes the row's `content` and, with no note, its title. It is
    // percent-encoded rather than run through `sanitizePlainText`, which would
    // decode `&region=` into `®ion=` (see `sanitizeUrlText`). A note that is
    // blank once its markup is gone falls back to the URL, like no note.
    const url = sanitizeUrlText(data.url);
    const note = data.note ? sanitizePlainText(data.note) : null;
    const result = await runInTenantContext(ctx, async (db) => {
        await assertTaskInTenant(db, ctx, taskId);
        await assertPaperEvidenceNamesNobody(db, ctx, taskId, [data.url, note]);
        const evidence = await db.evidence.create({
            data: {
                tenantId: ctx.tenantId,
                taskId,
                type: 'LINK',
                title: note?.trim() ? note : url,
                content: url,
                status: 'DRAFT',
                ownerUserId: ctx.userId,
            },
        });
        await logEvent(db, ctx, {
            action: 'TASK_EVIDENCE_LINKED',
            entityType: 'Task',
            entityId: taskId,
            details: `Evidence linked: ${url}`,
            detailsJson: { category: 'relationship', operation: 'linked', sourceEntity: 'Task', sourceId: taskId, targetEntity: 'Evidence', targetId: evidence.id, relation: 'LINK' },
        });
        return evidence;
    });
    await bumpEntityCacheVersion(ctx, 'task');
    return result;
}

/**
 * Detach evidence from a task — clears `Evidence.taskId` so the row
 * stays in the Evidence Library but no longer shows on this task's
 * Evidence tab (mirrors control evidence unlink: the association is
 * removed, the evidence survives).
 */
export async function unlinkTaskEvidence(
    ctx: RequestContext,
    taskId: string,
    evidenceId: string,
) {
    assertCanWriteTasks(ctx);
    const outcome = await runInTenantContext(ctx, async (db) => {
        await assertTaskInTenant(db, ctx, taskId);
        const evidence = await db.evidence.findFirst({
            where: { id: evidenceId, taskId, tenantId: ctx.tenantId },
            select: { id: true },
        });
        if (!evidence) throw notFound('Task evidence not found');
        await db.evidence.update({
            where: { id: evidenceId },
            data: { taskId: null },
        });
        await logEvent(db, ctx, {
            action: 'TASK_EVIDENCE_UNLINKED',
            entityType: 'Task',
            entityId: taskId,
            details: `Evidence unlinked: ${evidenceId}`,
            detailsJson: { category: 'relationship', operation: 'unlinked', sourceEntity: 'Task', sourceId: taskId, targetEntity: 'Evidence', targetId: evidenceId },
        });
        return { success: true };
    });
    await bumpEntityCacheVersion(ctx, 'task');
    return outcome;
}

// ─── Comments ───

export async function listTaskComments(ctx: RequestContext, taskId: string) {
    assertCanReadTasks(ctx);
    return runInTenantContext(ctx, (db) => TaskCommentRepository.listByTask(db, ctx, taskId));
}

export async function addTaskComment(ctx: RequestContext, taskId: string, body: string) {
    assertCanCommentOnTasks(ctx);
    // Epic C.5 — comments today are plain text. Strip any HTML the
    // client tries to inject before persistence so a future renderer
    // change (Markdown, HTML preview) can never accidentally re-enable
    // a stored XSS vector.
    const safeBody = sanitizePlainText(body);
    const result = await runInTenantContext(ctx, async (db) => {
        await assertTaskInTenant(db, ctx, taskId);
        const comment = await TaskCommentRepository.add(db, ctx, taskId, safeBody);
        await logEvent(db, ctx, {
            action: 'TASK_COMMENT_ADDED',
            entityType: 'Task',
            entityId: taskId,
            details: 'Comment added',
            detailsJson: { category: 'custom', event: 'task_comment_added' },
            metadata: { commentId: comment.id },
        });
        return comment;
    });
    await bumpEntityCacheVersion(ctx, 'task');
    // TP-2 — notify watchers of the new comment (bell). Keyed on the
    // comment id so each distinct comment is its own activity entry.
    await emitTaskWatcherActivity(ctx, taskId, 'commented', result.id, WATCH_DETAIL.commented);
    return result;
}

// ─── Watchers ───

export async function listTaskWatchers(ctx: RequestContext, taskId: string) {
    assertCanReadTasks(ctx);
    return runInTenantContext(ctx, (db) => TaskWatcherRepository.listByTask(db, ctx, taskId));
}

/**
 * Watching is a personal SUBSCRIPTION, not a mutation of the task: it
 * changes what lands in your notification feed, nothing about the work
 * item itself. Gating it on write meant a READER — who can open the task
 * and read every comment on it — could not ask to be told when it moved.
 * The watcher card rendered for them and was permanently inert.
 *
 * So the gate splits by TARGET, not by action:
 *   - watching YOURSELF needs read access only (self-service subscribe);
 *   - watching SOMEONE ELSE stays a write, because it puts notifications
 *     into another person's feed without their say-so.
 */
export async function addTaskWatcher(ctx: RequestContext, taskId: string, userId: string) {
    if (userId === ctx.userId) {
        assertCanReadTasks(ctx);
    } else {
        assertCanWriteTasks(ctx);
    }
    const result = await runInTenantContext(ctx, async (db) => {
        await assertTaskInTenant(db, ctx, taskId);
        await assertActiveMembers(db, ctx, [userId]);
        return TaskWatcherRepository.add(db, ctx, taskId, userId);
    });
    await bumpEntityCacheVersion(ctx, 'task');
    return result;
}

/** Mirror of `addTaskWatcher`: unsubscribing yourself needs read; removing someone else is a write. */
export async function removeTaskWatcher(ctx: RequestContext, taskId: string, userId: string) {
    if (userId === ctx.userId) {
        assertCanReadTasks(ctx);
    } else {
        assertCanWriteTasks(ctx);
    }
    const outcome = await runInTenantContext(ctx, async (db) => {
        await assertTaskInTenant(db, ctx, taskId);
        const result = await TaskWatcherRepository.remove(db, ctx, taskId, userId);
        if (!result) throw notFound('Watcher not found');
        return result;
    });
    await bumpEntityCacheVersion(ctx, 'task');
    return outcome;
}

// ─── Metrics ───

export async function getTaskMetrics(ctx: RequestContext) {
    assertCanReadTasks(ctx);
    return runInTenantReadContext(ctx, (db) => TaskRepository.metrics(db, ctx));
}

// ─── Activity Feed ───

export async function getTaskActivity(ctx: RequestContext, taskId: string) {
    assertCanReadTasks(ctx);
    return runInTenantContext(ctx, async (db) => {
        await requireVisibleTask(db, ctx, taskId);
        return db.auditLog.findMany({
            where: { tenantId: ctx.tenantId, entity: 'Task', entityId: taskId },
            orderBy: { createdAt: 'desc' },
            take: 50,
            include: { user: { select: { id: true, name: true, email: true } } },
        });
    });
}

// ─── Bulk Actions ───

export async function bulkAssignTasks(ctx: RequestContext, taskIds: string[], assigneeUserId: string | null) {
    assertCanAssignTasks(ctx);
    const outcome = await runInTenantContext(ctx, async (db) => {
        await assertActiveMembers(db, ctx, [assigneeUserId]);

        // TP-2 (hole 2b) — segregation of duties, matching the single-task
        // path. Bulk is an admin convenience, not an escape hatch: assigning
        // a task to the person who is already its reviewer collapses four
        // eyes into two. Checked against the DB rows, never a body value.
        if (assigneeUserId) {
            const conflicting = await db.task.findFirst({
                where: {
                    id: { in: taskIds },
                    tenantId: ctx.tenantId,
                    reviewerUserId: assigneeUserId,
                },
                select: { key: true },
            });
            if (conflicting) {
                throw badRequest(
                    `Cannot assign ${conflicting.key ?? 'a task'} to its own reviewer — assignee and reviewer must differ.`,
                );
            }
        }

        const rows = await TaskRepository.listByIds(db, ctx, taskIds);
        if (rows.length === 0) throw notFound('No matching tasks found');
        refuseModuleTaskWrite(rows);
        const applied = new Set(rows.map((r) => r.id));
        // #4278 — the tasks this action hands to someone NEW: a task that
        // already had this assignee is not news, and an unassign notifies
        // nobody (as on the single-task path).
        const newlyAssigned: NewlyAssignedTask[] = assigneeUserId
            ? rows
                  .filter((r) => r.assigneeUserId !== assigneeUserId)
                  .map((r) => ({ id: r.id, title: r.title, key: r.key, type: r.type, sourceModule: r.sourceModule }))
            : [];

        const result = await TaskRepository.bulkAssign(db, ctx, [...applied], assigneeUserId);
        // Audit only ids that actually resolved. Sequential by design —
        // audit rows are hash-chained under a per-tenant advisory lock.
        for (const id of applied) {
            await logEvent(db, ctx, {
                action: 'TASK_ASSIGNED',
                entityType: 'Task',
                entityId: id,
                details: assigneeUserId ? `Bulk assigned to ${assigneeUserId}` : 'Bulk unassigned',
                detailsJson: { category: 'custom', event: 'task_assigned' },
                metadata: { assigneeUserId, bulk: true },
            });
        }
        // #4278 — bulk Assign told nobody, while assigning one task emails
        // and bells the assignee. One email for the whole set, inside the
        // transaction like the single-task email.
        if (assigneeUserId) {
            await enqueueBulkTaskAssignedNotification(db, ctx, assigneeUserId, newlyAssigned);
        }
        return { result: { ...result, ...bulkResults(taskIds, applied) }, newlyAssigned };
    });
    // …and a bell per newly assigned task, after the commit.
    if (assigneeUserId) {
        await emitTaskAssignedNotifications(ctx, assigneeUserId, outcome.newlyAssigned);
    }
    await bumpEntityCacheVersion(ctx, 'task');
    return outcome.result;
}

/**
 * How a bulk status refusal names the task it stopped on: by the title the
 * user sees in the list, never by its database id. The refusal reaches the
 * user verbatim as the bulk action's error.
 */
function bulkStatusRefusalPrefix(task: { title?: string | null } | undefined): string {
    const title = task?.title?.trim();
    return title
        ? `Cannot change the status of "${title}": `
        : 'Cannot change the status of a selected task: ';
}

export async function bulkSetTaskStatus(ctx: RequestContext, taskIds: string[], status: string, resolution?: string) {
    assertCanWriteTasks(ctx);
    // One change per task (#5318). A repeated id was written once but
    // audited, reconciled and announced once per occurrence — a CONTROL_GAP
    // task queued two test runs, a POLICY_REVIEW task wrote two reviews.
    taskIds = [...new Set(taskIds)];

    // Audit Coherence S8 (2026-05-24) — bulk path enforces the same
    // resolution + transition gates as the single-task path. Bulk
    // operations are an admin convenience, not an escape hatch.
    if (isTerminalStatus(status)) {
        const trimmed = (resolution ?? '').trim();
        if (!trimmed) {
            throw badRequest(
                `A resolution is required when moving a task to ${taskStatusDisplayName(status)}.`,
            );
        }
        resolution = trimmed;
    }

    let changes: TaskStatusChange[] = [];
    const outcome = await runInTenantContext(ctx, async (db) => {
        // Pre-fetch the current state of every requested task so we
        // can (a) refuse the WHOLE batch if any row is on an illegal
        // transition (no partial writes), and (b) emit a per-row
        // audit entry with the REAL fromStatus instead of the prior
        // hardcoded null.
        const existingRows = await TaskRepository.listByIds(db, ctx, taskIds);
        refuseModuleTaskWrite(existingRows);
        const existingMap = new Map(existingRows.map((r) => [r.id, r]));
        changes = [];

        // First pass — all-or-nothing validation.
        for (const id of taskIds) {
            const existing = existingMap.get(id);
            if (!existing) {
                throw notFound(`Task ${id} not found`);
            }
            const fromStatus = existing.status;
            const err = checkTaskTransition(fromStatus, status);
            if (err) {
                throw badRequest(
                    `${bulkStatusRefusalPrefix(existing)}${formatTransitionError(err)}`,
                );
            }

            // TP-2 — the SAME reviewer sign-off gate the single-task path
            // applies. Without this, POST /tasks/bulk/status closed a
            // reviewer-gated task while skipping IN_REVIEW and the
            // reviewer-identity check — a four-eyes bypass. Rejecting the
            // whole batch (rather than silently skipping the row) matches the
            // existing all-or-nothing contract above: a bulk close that would
            // violate sign-off is an error the caller must see, not a partial
            // success they might not notice.
            const gateViolation = checkReviewerSignOffGate({
                reviewerUserId: existing.reviewerUserId,
                fromStatus,
                toStatus: status,
                actorUserId: ctx.userId,
            });
            if (gateViolation) {
                const detail = `${bulkStatusRefusalPrefix(existing)}${gateViolation.message}`;
                throw gateViolation.kind === 'wrong_actor'
                    ? forbidden(detail)
                    : badRequest(detail);
            }

            changes.push({
                taskId: id,
                fromStatus,
                toStatus: status,
                resolution: resolution ?? null,
                // Already read for the sign-off gate above — the bell
                // costs no extra query on this path either.
                reviewerUserId: existing.reviewerUserId ?? null,
            });
        }

        // B1-4 — the type-relevance gate the single-task path has always
        // applied. Without it `POST /tasks/bulk/status {status:'CLOSED'}`
        // was an escape hatch that closed an AUDIT_FINDING / CONTROL_GAP /
        // INCIDENT carrying neither a controlId nor a qualifying link.
        // `RELEVANCE_GATED_STATUSES` gates the READ as well so a
        // non-terminal bulk move costs no extra query; the RULE itself
        // lives in `assertTypeRelevanceForStatus` for both paths.
        if (RELEVANCE_GATED_STATUSES.has(status)) {
            // ONE batched read for the whole batch — `listByIds` selects
            // only the transition/reviewer columns. Bounded by the
            // request payload (same argument as `listByIds` itself).
            const relevanceRows = await db.task.findMany({ // guardrail-allow: unbounded
                where: { id: { in: taskIds }, tenantId: ctx.tenantId, deletedAt: null },
                select: { id: true, type: true, controlId: true },
            });
            await assertTypeRelevanceForStatus(
                db,
                ctx,
                status,
                relevanceRows,
                (id) => bulkStatusRefusalPrefix(existingMap.get(id)),
            );
        }

        const result = await TaskRepository.bulkSetStatus(db, ctx, taskIds, status, resolution);
        for (const change of changes) {
            // Same shared sequence the single-task path runs — audit,
            // then source reconciliation, on this transaction; the
            // automation emission follows the commit for both paths.
            // Only the audit payload differs (`Bulk …` + `bulk: true`).
            await applyTaskStatusPostWrite(db, ctx, change, () =>
                logEvent(db, ctx, {
                    action: 'TASK_STATUS_CHANGED',
                    entityType: 'Task',
                    entityId: change.taskId,
                    details: `Bulk status changed to ${status}`,
                    detailsJson: {
                        category: 'status_change',
                        entityName: 'Task',
                        fromStatus: change.fromStatus,
                        toStatus: status,
                    },
                    metadata: { status, resolution, bulk: true },
                }),
            );
        }
        return result;
    });
    await afterTaskStatusCommit(ctx, changes);
    return outcome;
}

export async function bulkSetTaskDueDate(ctx: RequestContext, taskIds: string[], dueAt: string | null) {
    assertCanWriteTasks(ctx);
    const outcome = await runInTenantContext(ctx, async (db) => {
        const rows = await TaskRepository.listByIds(db, ctx, taskIds);
        if (rows.length === 0) throw notFound('No matching tasks found');
        refuseModuleTaskWrite(rows);
        const applied = new Set(rows.map((r) => r.id));

        const result = await TaskRepository.bulkSetDueDate(db, ctx, [...applied], dueAt);
        for (const id of applied) {
            await logEvent(db, ctx, {
                action: 'TASK_UPDATED',
                entityType: 'Task',
                entityId: id,
                details: `Bulk due date set to ${dueAt || 'none'}`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'Task', operation: 'updated', summary: 'TASK_UPDATED' },
                metadata: { dueAt, bulk: true },
            });
        }
        return { ...result, ...bulkResults(taskIds, applied) };
    });
    await bumpEntityCacheVersion(ctx, 'task');
    return outcome;
}

// ─── By Control ───

export async function listTasksByControl(ctx: RequestContext, controlId: string) {
    assertCanReadTasks(ctx);
    return cachedListRead({
        ctx,
        entity: 'task',
        operation: 'listByControl',
        params: { controlId },
        loader: () =>
            runInTenantContext(ctx, (db) =>
                TaskRepository.list(db, ctx, { controlId }),
            ),
    });
}
