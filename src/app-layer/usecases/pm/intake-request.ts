/**
 * The PM module's intake requests (Islestone module A8; Islestone's
 * `usecases/intake-request.ts`, sub-phase 2.6a, same licensor; its owner
 * decisions 85, 90, 92, 95 and 96): a member sends one through an internal
 * form; a person who may triage accepts, declines, merges, snoozes, moves or
 * reopens it.
 *
 * - An intake request is not a work item. Accept creates the item through
 *   `createWorkItemInTx`, the create path's own core, in the same transaction
 *   as the request's claim, so the create's rules and audit keep their order.
 * - Every triage write locks the request row, checks the status
 *   (`checkTriage`) and the `If-Match` version, then claims it with one
 *   `updateMany` naming the statuses it starts from and that version: two
 *   people deciding at once make one decision, and the other gets a 409.
 * - Free text (title, text, text answers, the explanation and the remark) is
 *   sanitised before it is stored; the text, the answers and both remarks are
 *   encrypted by the manifest. Audit entries name ids, the channel and codes,
 *   never a title, text or answer.
 * - A member who sent one is made a watcher of the item it becomes. A public
 *   form's requester who confirmed their address (A9b, Islestone's decision
 *   89) and an email's verified sender (A9c) are emailed "accepted",
 *   "declined" (never for spam) or "merged", from inside the deciding
 *   transaction (`enqueueRequesterNotices`); the email names the form and the
 *   reference, never the request's own text.
 * - A spam decline can block the requester's address on the request's project
 *   (A9c), for a person who may also manage intake.
 *
 * A request received and a request decided are automation events (A35a). Not
 * yet ported, with its area: the request's files (A31).
 */
import type { IntakeDeclineReason, IntakeRequestStatus, WorkItemPriority } from '@prisma/client';

import { dayKey } from '@/app-layer/domain/pm/cycle';
import {
    acceptedDescription,
    checkTriage,
    planAcceptedFields,
    snoozeDateIsFuture,
    TRIAGE_FROM,
    TRIAGE_TO,
    type AcceptFieldTarget,
    type StoredAnswer,
    type TriageAction,
} from '@/app-layer/domain/pm/intake';
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { logEvent } from '@/app-layer/events/audit';
import { enqueueEmail } from '@/app-layer/notifications/enqueue';
import { assertCanReadGoals } from '@/app-layer/policies/pm/goal';
import {
    assertCanAcceptIntake,
    assertCanManageIntake,
    assertCanReadIntake,
    assertCanSendInternalRequests,
    assertCanTriageIntake,
    mayReadIntake,
} from '@/app-layer/policies/pm/intake';
import { seesProject, visibleProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { CustomFieldRepository } from '@/app-layer/repositories/pm/CustomFieldRepository';
import { IntakeEmailRepository } from '@/app-layer/repositories/pm/IntakeEmailRepository';
import {
    INTAKE_LIST_ORDER,
    IntakeRepository,
    type IntakeListFilter,
    type IntakeRequestDetailRow,
    type IntakeRequestListRow,
    type IntakeTriagePatch,
} from '@/app-layer/repositories/pm/IntakeRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { WorkItemWatcherRepository } from '@/app-layer/repositories/pm/WorkItemCollabRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { AppError, ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { readWorkspaceLocale, workspaceTranslator } from '@/lib/i18n/workspace-text';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { compactAnswers, compileIntakeRequestSchema, readDefinition, type IntakeAnswer, type IntakeFormDefinition } from '@/lib/pm/intake/form-definition';
import { intakeReference } from '@/lib/pm/intake/reference';
import type { IntakeRequestDetail, IntakeRequestPage, IntakeRequestRow, IntakeView, SuggestionShown } from '@/lib/pm/intake/types';
import { clampLimit, computeKeysetPage, decodeCursor, InvalidCursorError, type CursorPayload } from '@/lib/pm/pagination';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { recordAutomationEvent } from './automation-events';
import { ringIntakeReceived } from './bells';
import { cycleToday } from './cycle';
import { blockSenderInTx } from './intake-blocked-senders';
import { formIsOpen } from './intake-form';
import { askWhoSees, holdBothEnds, settleArrival } from './project-crossing';
import { inProjectSequenceQueue } from './project-sequence-queue';
import { createWorkItemInTx } from './work-item';

// ─── Shapes ───────────────────────────────────────────────────────────────

function dayOnly(d: Date | null): string | null {
    return d ? d.toISOString().slice(0, 10) : null;
}

function toRow(r: IntakeRequestListRow): IntakeRequestRow {
    return {
        id: r.id,
        projectId: r.projectId,
        channel: r.channel,
        formId: r.formId,
        formName: r.form?.name ?? null,
        status: r.status,
        title: r.title,
        requesterUserId: r.requesterUserId,
        snoozedUntil: dayOnly(r.snoozedUntil),
        decidedAt: r.decidedAt ? r.decidedAt.toISOString() : null,
        declineReason: r.declineReason,
        workItemId: r.workItemId,
        mergedIntoWorkItemId: r.mergedIntoWorkItemId,
        mergedIntoRequestId: r.mergedIntoRequestId,
        version: r.version,
        createdAt: r.createdAt.toISOString(),
    };
}

/** The stored answers, read back; anything unreadable reads as none (never thrown at a page). */
export function readStoredAnswers(raw: string | null): StoredAnswer[] {
    if (!raw) return [];
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(
            (a): a is StoredAnswer => typeof a === 'object' && a !== null && typeof (a as StoredAnswer).fieldId === 'string' && typeof (a as StoredAnswer).label === 'string',
        );
    } catch {
        return [];
    }
}

function today(): string {
    return dayKey(cycleToday());
}

function triagePreconditionRequired(): AppError {
    return new AppError('Send the version you read in an If-Match header: a decision on a request must name it.', 'PRECONDITION_REQUIRED', 428);
}

export function cleanTitle(raw: string): string {
    const title = sanitizePlainText(raw).replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!title) throw badRequest('A request needs a title.');
    return title.slice(0, 200);
}

export function cleanText(raw: string | null | undefined): string | null {
    if (raw === undefined || raw === null) return null;
    const text = sanitizePlainText(raw).trim();
    return text.length > 0 ? text : null;
}

// ─── The internal form's send ─────────────────────────────────────────────

/**
 * Send a request through an internal form (any member who sees the
 * project). A form that is not open now is a 404, whatever the reason.
 */
export async function sendIntakeRequest(ctx: RequestContext, formId: string, raw: unknown): Promise<IntakeRequestRow> {
    await assertCanSendInternalRequests(ctx);
    const created = await runInPmContext(ctx, async (db) => {
        const form = await IntakeRepository.getForm(db, ctx, formId);
        if (!form) throw notFound('Form not found');
        const v = await visibleProjects(ctx, db);
        const project = await ProjectRepository.getVisible(db, ctx, v, form.projectId);
        const intake = project ? await IntakeRepository.getProjectIntake(db, ctx, project.id) : null;
        if (!project || !formIsOpen(form, project, intake?.enabled === true)) throw notFound('Form not found');

        const definition = readDefinition(form.definitionJson);
        const parsed = compileIntakeRequestSchema(definition).safeParse(raw);
        if (!parsed.success) {
            const issue = parsed.error.issues[0];
            throw badRequest(issue?.message ?? 'The request is not valid.', { issues: parsed.error.issues.map((i) => ({ path: i.path, message: i.message })) });
        }
        const stored = storedAnswersOf(definition, parsed.data.answers as Partial<Record<string, IntakeAnswer>>);

        const row = await IntakeRepository.createRequest(db, ctx, {
            projectId: project.id,
            channel: 'INTERNAL_FORM',
            formId: form.id,
            formDefinitionVersion: form.definitionVersion,
            title: cleanTitle(parsed.data.title),
            requestBody: cleanText(parsed.data.body),
            answersJson: stored.length > 0 ? JSON.stringify(stored) : null,
            requesterUserId: ctx.userId,
        });
        await logEvent(db, ctx, {
            action: 'INTAKE_REQUEST_RECEIVED',
            entityType: 'IntakeRequest',
            entityId: row.id,
            details: `Request received in project ${project.keyPrefix} through form ${form.id}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'IntakeRequest', operation: 'created', summary: 'INTAKE_REQUEST_RECEIVED' },
            metadata: { projectId: project.id, channel: 'INTERNAL_FORM', formId: form.id, formDefinitionVersion: form.definitionVersion },
        });
        recordAutomationEvent(db, ctx, {
            event: 'INTAKE_REQUEST_RECEIVED',
            entityId: row.id,
            stableKey: row.id,
            data: { projectId: project.id, channel: 'INTERNAL_FORM', status: 'PENDING', formId: form.id, workItemId: null, declineReason: null },
        });
        ringIntakeReceived(db, ctx, row, project.keyPrefix);
        return row;
    });
    return toRow(created);
}

/**
 * A request's answers as stored: a snapshot of each answered field (so a
 * later edit of the form never changes what an old request shows), every
 * text sanitised. Shared by the internal and the public send.
 */
export function storedAnswersOf(definition: IntakeFormDefinition, raw: Partial<Record<string, IntakeAnswer>>): StoredAnswer[] {
    const answers = compactAnswers(definition, raw);
    return definition.fields
        .filter((f) => answers[f.id] !== undefined)
        .map((f) => {
            const v0 = answers[f.id]!;
            const value = typeof v0 === 'string' ? sanitizePlainText(v0).trim() : Array.isArray(v0) ? v0.map((x) => sanitizePlainText(x)) : v0;
            return { fieldId: f.id, label: f.label, kind: f.kind, customFieldId: f.customFieldId ?? null, value };
        });
}

// ─── Reads ────────────────────────────────────────────────────────────────

const VIEW_FILTER: Record<IntakeView, Omit<IntakeListFilter, 'projectId' | 'channel' | 'formId'>> = {
    new: { statuses: ['PENDING'] },
    snoozed: { statuses: ['SNOOZED'] },
    spam: { statuses: ['DECLINED'], declineReason: { is: 'SPAM' } },
    decided: { statuses: ['ACCEPTED', 'DECLINED', 'MERGED'], declineReason: { not: 'SPAM' } },
};

export interface ListIntakeQuery {
    view?: IntakeView;
    projectId?: string;
    formId?: string;
    cursor?: string;
    limit?: number;
}

export async function listIntakeRequests(ctx: RequestContext, query: ListIntakeQuery = {}): Promise<IntakeRequestPage> {
    await assertCanReadIntake(ctx);
    const limit = clampLimit(query.limit);
    let cursor: CursorPayload | undefined;
    if (query.cursor) {
        try {
            cursor = decodeCursor(query.cursor, INTAKE_LIST_ORDER);
        } catch (err) {
            if (err instanceof InvalidCursorError) throw badRequest('Invalid cursor.');
            throw err;
        }
    }
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const rows = await IntakeRepository.listRequests(
            db,
            ctx,
            v,
            { ...VIEW_FILTER[query.view ?? 'new'], projectId: query.projectId, formId: query.formId },
            { limit, cursor },
        );
        const page = computeKeysetPage(rows, limit, INTAKE_LIST_ORDER);
        return { items: page.items.map(toRow), pageInfo: page.pageInfo };
    });
}

/** New requests per visible project the caller may read, or of one project (its page's link, f5); `{}` without `intake.view`. */
export async function countPendingIntake(ctx: RequestContext, query: { projectId?: string } = {}): Promise<{ total: number; byProject: Record<string, number> }> {
    if (!mayReadIntake(ctx)) return { total: 0, byProject: {} };
    return runInPmReadContext(ctx, async (db) => {
        const rows = await IntakeRepository.countPendingByProject(db, ctx, await visibleProjects(ctx, db), query.projectId ? [query.projectId] : undefined);
        const byProject = Object.fromEntries(rows.map((r) => [r.projectId, r.count]));
        return { total: rows.reduce((n, r) => n + r.count, 0), byProject };
    });
}

async function detailOf(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, r: IntakeRequestDetailRow): Promise<IntakeRequestDetail> {
    const itemIds = [r.workItemId, r.mergedIntoWorkItemId].filter((x): x is string => !!x);
    const items = await WorkItemRepository.keysOf(db, ctx, v, itemIds);
    const keyFor = (id: string | null) => {
        const it = id ? items.find((i) => i.id === id) : undefined;
        return it ? formatKey(it.project.keyPrefix, it.number) : null;
    };
    return {
        ...toRow(r),
        body: r.requestBody,
        answers: readStoredAnswers(r.answersJson).map((a) => ({ fieldId: a.fieldId, label: a.label, kind: a.kind, value: a.value })),
        snoozedByUserId: r.snoozedByUserId,
        decidedByUserId: r.decidedByUserId,
        declineExplanation: r.declineExplanation,
        internalRemark: r.internalRemark,
        workItemKey: keyFor(r.workItemId),
        mergedIntoWorkItemKey: keyFor(r.mergedIntoWorkItemId),
        mergedRequestCount: await IntakeRepository.countMergedInto(db, ctx, r.id),
        requesterName: r.requesterDisplayName,
        requesterEmail: r.requesterAddress,
        requesterUpdates: r.updatesConfirmedAt ? 'CONFIRMED' : r.updatesRequested ? 'ASKED' : 'NONE',
        senderCheck: r.senderCheck,
        attachmentsDropped: r.attachmentsDropped,
        followUps:
            r.channel === 'EMAIL'
                ? (await IntakeEmailRepository.listFollowUps(db, ctx, r.id)).map((f) => ({
                      id: f.id,
                      body: f.followUpBody,
                      attachmentsDropped: f.attachmentsDropped,
                      createdAt: f.createdAt.toISOString(),
                  }))
                : [],
        senderBlockable: r.requesterAddressHash !== null,
    };
}

export async function getIntakeRequest(ctx: RequestContext, id: string): Promise<IntakeRequestDetail> {
    await assertCanReadIntake(ctx, id);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const r = await IntakeRepository.getRequest(db, ctx, v, id);
        if (!r) throw notFound('Request not found');
        return detailOf(db, ctx, v, r);
    });
}

// ─── Triage ───────────────────────────────────────────────────────────────

/**
 * The gate of every triage write: lock the visible request, refuse a status
 * the action cannot start from (409, the reason named), refuse a stale
 * version (409 `VERSION_CONFLICT` with the current request).
 */
async function lockForTriage(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, id: string, action: TriageAction, version: number) {
    const before = await IntakeRepository.getRequest(db, ctx, v, id);
    if (!before) throw notFound('Request not found');
    await IntakeRepository.lockRequest(db, ctx, id);
    const r = (await IntakeRepository.getRequest(db, ctx, v, id))!;
    if (r.version !== version) {
        throw new ConflictError('The request changed since you read it.', { reason: 'VERSION_CONFLICT', version: r.version, request: await detailOf(db, ctx, v, r) });
    }
    const refusal = checkTriage(action, r.status);
    if (refusal) throw new ConflictError(refusal.message, { reason: refusal.reason });
    return r;
}

async function claim(db: PrismaTx, ctx: RequestContext, r: IntakeRequestDetailRow, action: TriageAction, patch: IntakeTriagePatch): Promise<void> {
    const to = TRIAGE_TO[action];
    const n = await IntakeRepository.claimAndUpdate(db, ctx, r.id, TRIAGE_FROM[action], r.version, { ...(to ? { status: to } : {}), ...patch });
    // The row is locked: a miss here means the gate and the claim disagree.
    if (n === 0) throw new ConflictError('The request changed since you read it.', { reason: 'VERSION_CONFLICT' });
}

const ACTION_AUDIT: Record<TriageAction, string> = {
    accept: 'INTAKE_REQUEST_ACCEPTED',
    decline: 'INTAKE_REQUEST_DECLINED',
    merge: 'INTAKE_REQUEST_MERGED',
    snooze: 'INTAKE_REQUEST_SNOOZED',
    move: 'INTAKE_REQUEST_MOVED',
    edit: 'INTAKE_REQUEST_UPDATED',
    reopen: 'INTAKE_REQUEST_REOPENED',
};

/** The three actions that decide a request, each an automation event (Islestone's decision 618). */
const DECIDED_AS: Partial<Record<TriageAction, 'ACCEPTED' | 'DECLINED' | 'MERGED'>> = { accept: 'ACCEPTED', decline: 'DECLINED', merge: 'MERGED' };

async function auditTriage(
    db: PrismaTx,
    ctx: RequestContext,
    r: IntakeRequestDetailRow,
    action: TriageAction,
    metadata: Record<string, unknown>,
    decided: { workItemId?: string | null; declineReason?: IntakeDeclineReason } = {},
) {
    const toStatus: IntakeRequestStatus = TRIAGE_TO[action] ?? r.status;
    await logEvent(db, ctx, {
        action: ACTION_AUDIT[action],
        entityType: 'IntakeRequest',
        entityId: r.id,
        details: `${ACTION_AUDIT[action]} for request ${r.id}`,
        detailsJson: { category: 'status_change', entityName: 'IntakeRequest', fromStatus: r.status, toStatus, ...(decided.declineReason ? { reason: decided.declineReason } : {}) },
        metadata: { projectId: r.projectId, channel: r.channel, ...metadata },
    });
    const status = DECIDED_AS[action];
    if (status) {
        recordAutomationEvent(db, ctx, {
            event: 'INTAKE_REQUEST_DECIDED',
            entityId: r.id,
            // The decision's own version: a reopened request decided again is a new event.
            stableKey: `${r.id}:v${r.version + 1}`,
            data: { projectId: r.projectId, channel: r.channel, status, formId: r.formId, workItemId: decided.workItemId ?? null, declineReason: decided.declineReason ?? null },
        });
    }
}

/**
 * Inside a decision's transaction: email each of `ids` that is a request from
 * outside whose requester asked for updates and confirmed their address (A9b,
 * Islestone's decision 89), or wrote from a verified one (A9c). One outbox row per request (its id is the dedupe
 * entity); the workspace's email switch is honoured by `enqueueEmail`, and
 * the outbox sends the email only while the workspace holds PM. The email is
 * in the workspace's language and names the form and the reference, never the
 * request's text.
 */
export async function enqueueRequesterNotices(
    db: PrismaTx,
    ctx: RequestContext,
    ids: readonly string[],
    notice: { kind: 'ACCEPTED' | 'MERGED' } | { kind: 'DECLINED'; reason: Exclude<IntakeDeclineReason, 'SPAM'>; explanation: string | null },
): Promise<number> {
    const rows = await IntakeRepository.listConfirmedRequesters(db, ctx, ids);
    if (rows.length === 0) return 0;
    const reasonLabel =
        notice.kind === 'DECLINED' ? (await workspaceTranslator(await readWorkspaceLocale(db, ctx.tenantId), 'modules.pm.intake.reason'))(notice.reason) : null;
    let sent = 0;
    for (const row of rows) {
        if (!row.requesterAddress) continue;
        const queued = await enqueueEmail(db, {
            tenantId: ctx.tenantId,
            type: notice.kind === 'ACCEPTED' ? 'PM_INTAKE_ACCEPTED' : notice.kind === 'MERGED' ? 'PM_INTAKE_MERGED' : 'PM_INTAKE_DECLINED',
            toEmail: row.requesterAddress,
            entityId: row.id,
            payload: {
                module: 'PM',
                fields: {
                    formName: row.form?.name ?? null,
                    reference: intakeReference(row.id),
                    ...(notice.kind === 'DECLINED' ? { reasonLabel, explanation: notice.explanation } : {}),
                },
            },
            sourceModules: ['PM'],
            requestId: ctx.requestId,
        });
        if (queued) sent++;
    }
    return sent;
}

export interface AcceptIntakeInput {
    /** Another project to create the item in (its custom fields are not filled). */
    projectId?: string;
    typeId: string;
    /** A Backlog or Unstarted state of the target project's team; the team's default when absent. */
    stateId?: string;
    priority?: WorkItemPriority;
    assigneeId?: string | null;
    labelIds?: string[];
    cycleId?: string | null;
    /** A milestone of the target project (A7a), who the item waits on (A10a), and dates. */
    milestoneId?: string | null;
    waitingOnUserId?: string | null;
    /** The item's own goal (A16b); naming one asks `pm_goals.view`. */
    goalId?: string | null;
    /** The estimate (A19a), in the column of the target project's team's unit. */
    estimatePoints?: number | null;
    estimateMinutes?: number | null;
    startDate?: string | null;
    dueDate?: string | null;
    /** Overrides the request's title or text for the item. */
    title?: string;
    description?: string | null;
    /** What an AI model had filled the dialog with (7.2b), as it was shown. It changes nothing here: it is compared with what was accepted. */
    suggestion?: SuggestionShown & { answerId: string };
}

/**
 * Run an accept in its target project's queue (`inProjectSequenceQueue`): the
 * project the accept names, else the request's own, read first in a short
 * read of its own. A request the caller cannot see runs directly, and the
 * accept's own transaction answers the 404. If a move changes the request's
 * project in between, the sequence row's lock inside the transaction still
 * serialises the create; the queue only no longer spares it the wait.
 */
async function inAcceptQueue<T>(ctx: RequestContext, id: string, projectId: string | undefined, fn: () => Promise<T>): Promise<T> {
    const target =
        projectId ??
        (await runInPmReadContext(ctx, async (db) => (await IntakeRepository.getRequest(db, ctx, await visibleProjects(ctx, db), id))?.projectId ?? null));
    return target ? inProjectSequenceQueue(ctx.tenantId, target, fn) : fn();
}

/**
 * Accept: create the work item and mark the request, in one transaction.
 * The requester (and the requesters of requests merged into this one) become
 * watchers of the item while they are active members.
 */
export async function acceptIntakeRequest(ctx: RequestContext, id: string, input: AcceptIntakeInput, expectedVersion?: number): Promise<IntakeRequestDetail> {
    await assertCanAcceptIntake(ctx, id);
    if (input.goalId) await assertCanReadGoals(ctx, 'Goal', input.goalId);
    if (expectedVersion === undefined) throw triagePreconditionRequired();
    // The item is numbered under the target project's key-sequence row, so an
    // accept waits its turn in that project's queue before it opens its
    // transaction, as a create does: a waiting accept holds no pooled connection.
    const accepted = await inAcceptQueue(ctx, id, input.projectId, () =>
        runInPmContext(ctx, async (db) => {
            const v = await visibleProjects(ctx, db);
            const r = await lockForTriage(db, ctx, v, id, 'accept', expectedVersion);
            const targetProjectId = input.projectId ?? r.projectId;
            const project = await ProjectRepository.getVisible(db, ctx, v, targetProjectId);
            if (!project) throw notFound('Project not found');
            if (input.stateId) {
                const state = await TeamRepository.getState(db, ctx, input.stateId);
                if (state && state.category !== 'BACKLOG' && state.category !== 'UNSTARTED') {
                    throw badRequest('An accepted request starts in a Backlog or Unstarted state.');
                }
            }

            // The answers fill the target project's custom fields when they can,
            // and the rest are appended to the description.
            const answers = readStoredAnswers(r.answersJson);
            const targets = new Map<string, AcceptFieldTarget>(
                targetProjectId === r.projectId && answers.some((a) => a.customFieldId)
                    ? (await CustomFieldRepository.listFields(db, ctx, targetProjectId)).map((f) => [f.id, f])
                    : [],
            );
            const plan = planAcceptedFields(answers, targets);
            const created = await createWorkItemInTx(
                db,
                ctx,
                {
                    projectId: targetProjectId,
                    typeId: input.typeId,
                    title: input.title ?? r.title,
                    description: acceptedDescription(input.description !== undefined ? input.description : r.requestBody, plan.lines),
                    stateId: input.stateId,
                    priority: input.priority,
                    assigneeId: input.assigneeId ?? null,
                    labelIds: input.labelIds,
                    cycleId: input.cycleId ?? null,
                    milestoneId: input.milestoneId ?? null,
                    goalId: input.goalId ?? null,
                    waitingOnUserId: input.waitingOnUserId ?? null,
                    ...(input.estimatePoints !== undefined ? { estimatePoints: input.estimatePoints } : {}),
                    ...(input.estimateMinutes !== undefined ? { estimateMinutes: input.estimateMinutes } : {}),
                    startDate: input.startDate ?? null,
                    dueDate: input.dueDate ?? null,
                    customFields: plan.customFields,
                },
                // An answer mapped to a field the type hides is skipped and named, never a refusal (A10b).
                { projected: 'customFields', fromOutside: true, metadata: { intakeRequestId: r.id, intakeChannel: r.channel } },
            );

            await claim(db, ctx, r, 'accept', { decidedAt: new Date(), decidedByUserId: ctx.userId, workItemId: created.id, snoozedUntil: null, snoozedByUserId: null });
            const merged = await IntakeRepository.listMergedInto(db, ctx, r.id);
            // A public requester who confirmed, and those merged into this request, are told (A9b).
            await enqueueRequesterNotices(db, ctx, [r.id, ...merged.map((m) => m.id)], { kind: 'ACCEPTED' });
            const requesters = [r.requesterUserId, ...merged.map((m) => m.requesterUserId)].filter((x): x is string => !!x);
            // Read FOR KEY SHARE (the item is this transaction's own new row): a
            // requester's removal in flight is waited for and they are skipped,
            // never met by the watcher row's foreign key.
            const active = requesters.length > 0 ? await PmMemberRepository.lockActiveUserIds(db, ctx, targetProjectId, requesters) : new Set<string>();
            for (const userId of active) {
                // guardrail-allow: n+1 — one watcher row per requester, bounded by the merged requests of one request.
                await WorkItemWatcherRepository.add(db, ctx, created.id, userId);
            }
            // The suggestion the dialog was filled from, by the answer's id as the dialog names it: the decision log says what stood of it.
            const suggested = input.suggestion ? { suggestionAnswerId: input.suggestion.answerId } : {};
            await auditTriage(db, ctx, r, 'accept', { workItemId: created.id, targetProjectId, mergedRequests: merged.length, ...suggested }, { workItemId: created.id });
            const after = (await IntakeRepository.getRequest(db, ctx, v, id))!;
            return { detail: await detailOf(db, ctx, v, after), projectId: targetProjectId };
        }),
    );
    if (input.suggestion) {
        const { answerId, ...shown } = input.suggestion;
        // Loaded only here: it brings the door to the model with it, which no other accept needs.
        const { recordSuggestionAccepted } = await import('./intake-suggestion');
        await recordSuggestionAccepted(ctx, answerId, shown, { projectId: accepted.projectId, typeId: input.typeId, labelIds: input.labelIds, priority: input.priority });
    }
    return accepted.detail;
}

export interface DeclineIntakeInput {
    reason: IntakeDeclineReason;
    /** For the requester (emailed to an outside requester who confirmed their address). */
    explanation?: string | null;
    /** Never sent. */
    remark?: string | null;
    /** With SPAM: block the requester's address on the request's project (A9c; `pm_intake.manage`). */
    blockSender?: boolean;
}

export async function declineIntakeRequest(ctx: RequestContext, id: string, input: DeclineIntakeInput, expectedVersion?: number): Promise<IntakeRequestDetail> {
    await assertCanTriageIntake(ctx, id);
    if (input.blockSender) {
        if (input.reason !== 'SPAM') throw badRequest('Only a spam decline blocks the sender.');
        // Blocked senders are managed under `pm_intake.manage` (decision 92), also from triage.
        await assertCanManageIntake(ctx, id);
    }
    if (expectedVersion === undefined) throw triagePreconditionRequired();
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const r = await lockForTriage(db, ctx, v, id, 'decline', expectedVersion);
        if (input.blockSender && !r.requesterAddressHash) {
            throw new ConflictError('The request has no sender address to block.', { reason: 'NO_SENDER_ADDRESS' });
        }
        // A spam decline sends nothing, so it keeps no explanation.
        const explanation = input.reason === 'SPAM' ? null : cleanText(input.explanation);
        await claim(db, ctx, r, 'decline', {
            decidedAt: new Date(),
            decidedByUserId: ctx.userId,
            declineReason: input.reason,
            declineExplanation: explanation,
            internalRemark: cleanText(input.remark),
            snoozedUntil: null,
            snoozedByUserId: null,
        });
        // A confirmed public requester is told, with the explanation (A9b).
        if (input.reason !== 'SPAM') await enqueueRequesterNotices(db, ctx, [r.id], { kind: 'DECLINED', reason: input.reason, explanation });
        await auditTriage(db, ctx, r, 'decline', { declineReason: input.reason }, { declineReason: input.reason });
        if (input.blockSender && r.requesterAddressHash) {
            await blockSenderInTx(db, ctx, { projectId: r.projectId, addressHash: r.requesterAddressHash, via: 'SPAM_DECLINE' });
        }
        return detailOf(db, ctx, v, (await IntakeRepository.getRequest(db, ctx, v, id))!);
    });
}

export type MergeIntakeInput = { workItemId: string; requestId?: undefined } | { requestId: string; workItemId?: undefined };

/**
 * Merge into a live work item the caller can see, or into another open
 * request (never a merged one, never itself). Requests merged into this one
 * follow it to the new target, so no chain forms. Both requests are locked
 * in id order, so two crossing merges cannot deadlock.
 */
export async function mergeIntakeRequest(ctx: RequestContext, id: string, input: MergeIntakeInput, expectedVersion?: number): Promise<IntakeRequestDetail> {
    await assertCanTriageIntake(ctx, id);
    if (expectedVersion === undefined) throw triagePreconditionRequired();
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        if (input.requestId) {
            if (input.requestId === id) throw badRequest('A request cannot be merged into itself.');
            for (const lockId of [id, input.requestId].sort()) {
                // guardrail-allow: n+1 — two row locks, in id order.
                await IntakeRepository.lockRequest(db, ctx, lockId);
            }
        }
        const r = await lockForTriage(db, ctx, v, id, 'merge', expectedVersion);
        const patch: IntakeTriagePatch = { decidedAt: new Date(), decidedByUserId: ctx.userId, snoozedUntil: null, snoozedByUserId: null };
        if (input.workItemId) {
            const item = await WorkItemRepository.findVisible(db, ctx, v, input.workItemId);
            if (!item) throw notFound('Work item not found');
            patch.mergedIntoWorkItemId = item.id;
        } else {
            const target = await IntakeRepository.getRequest(db, ctx, v, input.requestId!);
            if (!target) throw notFound('Request not found');
            if (target.status !== 'PENDING' && target.status !== 'SNOOZED') {
                throw new ConflictError('A request can be merged only into a new or snoozed request.', { reason: 'MERGE_TARGET_NOT_OPEN' });
            }
            patch.mergedIntoRequestId = target.id;
        }
        await claim(db, ctx, r, 'merge', patch);
        // A confirmed public requester is told their request is handled with another (A9b).
        await enqueueRequesterNotices(db, ctx, [r.id], { kind: 'MERGED' });
        // Requests merged into this one now follow its target.
        await IntakeRepository.repointMerged(db, ctx, r.id, patch.mergedIntoWorkItemId ? { workItemId: patch.mergedIntoWorkItemId } : { requestId: patch.mergedIntoRequestId! });
        await auditTriage(
            db,
            ctx,
            r,
            'merge',
            patch.mergedIntoWorkItemId ? { mergedIntoWorkItemId: patch.mergedIntoWorkItemId } : { mergedIntoRequestId: patch.mergedIntoRequestId },
        );
        return detailOf(db, ctx, v, (await IntakeRepository.getRequest(db, ctx, v, id))!);
    });
}

/** Snooze until a date after today (date-only, `NOTIFICATIONS_TZ`). */
export async function snoozeIntakeRequest(ctx: RequestContext, id: string, input: { until: string }, expectedVersion?: number): Promise<IntakeRequestDetail> {
    await assertCanTriageIntake(ctx, id);
    if (expectedVersion === undefined) throw triagePreconditionRequired();
    if (!snoozeDateIsFuture(input.until, today())) throw badRequest('Snooze a request until a day after today.');
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const r = await lockForTriage(db, ctx, v, id, 'snooze', expectedVersion);
        await claim(db, ctx, r, 'snooze', { snoozedUntil: new Date(`${input.until}T00:00:00Z`), snoozedByUserId: ctx.userId });
        await auditTriage(db, ctx, r, 'snooze', { snoozedUntil: input.until });
        return detailOf(db, ctx, v, (await IntakeRepository.getRequest(db, ctx, v, id))!);
    });
}

/** Move to another visible, live project whose intake is on. */
export async function moveIntakeRequest(ctx: RequestContext, id: string, input: { projectId: string; confirmWhoSees?: boolean }, expectedVersion?: number): Promise<IntakeRequestDetail> {
    await assertCanTriageIntake(ctx, id);
    if (expectedVersion === undefined) throw triagePreconditionRequired();
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const r = await lockForTriage(db, ctx, v, id, 'move', expectedVersion);
        if (input.projectId === r.projectId) return detailOf(db, ctx, v, r);
        const project = await ProjectRepository.getVisible(db, ctx, v, input.projectId);
        if (!project) throw notFound('Project not found');
        const intake = await IntakeRepository.getProjectIntake(db, ctx, project.id);
        if (project.archivedAt || intake?.enabled !== true) {
            throw new ConflictError(`${project.name} does not take requests.`, { reason: 'INTAKE_OFF' });
        }
        // 8.4d: who sees either project stands still until this commits, and the mover still sees both. A request names nobody of the workspace who works on it.
        const crossing = { from: r.projectId, to: project.id };
        const sees = await holdBothEnds(db, ctx, crossing);
        if (!seesProject(sees, r.projectId)) throw notFound('Request not found');
        if (!seesProject(sees, project.id)) throw notFound('Project not found');
        await askWhoSees(db, ctx, crossing, input.confirmWhoSees, async () => []);
        await claim(db, ctx, r, 'move', { projectId: project.id });
        await settleArrival(db, ctx, project.id);
        await auditTriage(db, ctx, r, 'move', { fromProjectId: r.projectId, toProjectId: project.id });
        return detailOf(db, ctx, v, (await IntakeRepository.getRequest(db, ctx, v, id))!);
    });
}

/** Change a new or snoozed request's title or text. */
export async function editIntakeRequest(
    ctx: RequestContext,
    id: string,
    input: { title?: string; body?: string | null },
    expectedVersion?: number,
): Promise<IntakeRequestDetail> {
    await assertCanTriageIntake(ctx, id);
    if (expectedVersion === undefined) throw triagePreconditionRequired();
    const patch: IntakeTriagePatch = {};
    const changed: string[] = [];
    if (input.title !== undefined) {
        patch.title = cleanTitle(input.title);
        changed.push('title');
    }
    if (input.body !== undefined) {
        patch.requestBody = cleanText(input.body);
        changed.push('body');
    }
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const r = await lockForTriage(db, ctx, v, id, 'edit', expectedVersion);
        if (changed.length === 0) return detailOf(db, ctx, v, r);
        await claim(db, ctx, r, 'edit', patch);
        await auditTriage(db, ctx, r, 'edit', { changedFields: changed });
        return detailOf(db, ctx, v, (await IntakeRepository.getRequest(db, ctx, v, id))!);
    });
}

/** Back to new: a snoozed, declined or merged request, while it is kept. */
export async function reopenIntakeRequest(ctx: RequestContext, id: string, expectedVersion?: number): Promise<IntakeRequestDetail> {
    await assertCanTriageIntake(ctx, id);
    if (expectedVersion === undefined) throw triagePreconditionRequired();
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const r = await lockForTriage(db, ctx, v, id, 'reopen', expectedVersion);
        await claim(db, ctx, r, 'reopen', {
            decidedAt: null,
            decidedByUserId: null,
            declineReason: null,
            declineExplanation: null,
            mergedIntoWorkItemId: null,
            mergedIntoRequestId: null,
            snoozedUntil: null,
            snoozedByUserId: null,
        });
        await auditTriage(db, ctx, r, 'reopen', {});
        return detailOf(db, ctx, v, (await IntakeRepository.getRequest(db, ctx, v, id))!);
    });
}
