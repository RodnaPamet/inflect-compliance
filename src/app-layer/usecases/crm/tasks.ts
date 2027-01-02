/**
 * CRM's follow-ups (Inflect Business P05.1b) on the one task engine (U23).
 *
 * CRM keeps no task model. A follow-up is a `Task` with `sourceModule = CRM`,
 * linked to one account (`ACCOUNT`) and, optionally, to one of that account's
 * deals (`DEAL`), written only through the Platform primitives in
 * `usecases/task-module.ts`. Each command here, in ONE transaction, checks who
 * acts, changes the task only if it still has the version the caller read,
 * appends exactly one fact to the account's timeline (naming the task, its new
 * version and the deal) and writes the audit row.
 *
 * Statuses, as a seller reads them: To do (`OPEN`), In progress
 * (`IN_PROGRESS`), Done (`CLOSED`, with `completedAt`), Cancelled
 * (`CANCELED`). No other status is ever written by CRM.
 *
 * Who may do what:
 * - reading takes `crm.view` and seeing the account;
 * - opening a task takes `crm.accounts_manage` and being allowed to change
 *   the account (a private account is its owner's alone);
 * - working a task (start, complete, reopen, cancel, reschedule, edit) takes
 *   `crm.accounts_manage` and being its assignee, its creator, nobody's task
 *   yet, or a sales manager (`crm.team_manage`);
 * - giving a task to someone else takes `crm.team_manage` and an ACTIVE
 *   member, and a task on a private account is only ever its owner's.
 *
 * A task on a private account names the owner as its only reader
 * (`Task.visibleToUserId`), so it is hidden from everybody else in every list,
 * route and tool. `syncCrmAccountTaskReaders` keeps that true when the account
 * changes visibility.
 *
 * A command that finds the task already where it asks for it (completing a
 * done task, cancelling a cancelled one) changes nothing, records nothing and
 * answers `replayed`, whatever version it names: two people completing the
 * same task at once leave one completion. Any other command from an old
 * version is refused (409 `CRM_STALE_VERSION`) with the task as it is now.
 */
import type { CrmRecordVisibility, Prisma, TaskStatus } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, runInTenantReadContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { appendAuditEntry } from '@/lib/audit';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import {
    canonicalTimeZone,
    deadlineJson,
    deadlineOf,
    endOfLocalDay,
    isPastDeadline,
    localDateOf,
    parseLocalDate,
    startOfLocalDay,
    type TaskDeadline,
    type TaskDeadlineJson,
} from '@/lib/tasks/deadline';
import {
    changeModuleTaskInTx,
    createModuleTaskInTx,
    listModuleTasksInTx,
    moduleTaskFingerprint,
    moduleTasksChanged,
    readModuleTaskInTx,
    reassignOpenModuleTasksInTx,
    setModuleTaskReaderInTx,
    type ModuleTaskChange,
    type ModuleTaskQuery,
    type ModuleTaskRow,
} from '@/app-layer/usecases/task-module';
import { ownReminderTimeZone } from '@/app-layer/usecases/task-reminders';
import { assertCrm, holdsCrmKey, isRecordId, visibleDealWhere, visibleRecordWhere } from './policy';
import { appendTimeline, assertActiveMember, crmText, pageSize } from './records';

/** The zone a deadline is read in when the caller names none (P05.3 makes it each person's). */
export const CRM_DEFAULT_TIME_ZONE = 'Europe/Sofia';

/** The longest task title CRM keeps, in characters. */
export const CRM_TASK_TITLE_MAX = 300;

/**
 * A caller's create key: 8 to 128 letters, digits, `_` or `-`. Stored as
 * `crm:<key>`, so it never meets another module's keys.
 */
export const CRM_TASK_CREATE_KEY = /^[A-Za-z0-9_-]{8,128}$/;

/** How far ahead of the server's clock a stated completion time may be. */
const COMPLETION_CLOCK_SKEW_MS = 5 * 60 * 1000;

/** A CRM task's status as the API and the screens read it (the screens keep their own copy; a unit test holds the two equal). */
export const CRM_TASK_STATUSES = ['TO_DO', 'IN_PROGRESS', 'DONE', 'CANCELLED'] as const;
export type CrmTaskStatus = (typeof CRM_TASK_STATUSES)[number];

const OPEN_STATUSES: readonly TaskStatus[] = ['OPEN', 'IN_PROGRESS'];
const DONE_STATUSES: readonly TaskStatus[] = ['CLOSED', 'RESOLVED'];

function crmTaskStatus(status: TaskStatus): CrmTaskStatus {
    if (status === 'IN_PROGRESS') return 'IN_PROGRESS';
    if (status === 'CLOSED' || status === 'RESOLVED') return 'DONE';
    if (status === 'CANCELED') return 'CANCELLED';
    return 'TO_DO';
}

function isOpen(status: TaskStatus): boolean {
    return crmTaskStatus(status) === 'TO_DO' || crmTaskStatus(status) === 'IN_PROGRESS';
}

/** A CRM task as the API and the screens read it. */
export interface CrmTaskView {
    id: string;
    key: string | null;
    title: string;
    description: string | null;
    status: CrmTaskStatus;
    version: number;
    /** Raised whenever the deadline moves: a reminder belongs to one due version. */
    dueVersion: number;
    deadline: TaskDeadlineJson | null;
    /** The instant the deadline passes (a date-only deadline: the day's last millisecond in its zone). */
    dueAt: Date | null;
    overdue: boolean;
    accountId: string;
    dealId: string | null;
    assigneeUserId: string | null;
    createdByUserId: string;
    /** Only its reader sees it: a task on an account private to its owner. */
    private: boolean;
    completedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
}

function toView(row: ModuleTaskRow, now: Date = new Date()): CrmTaskView {
    const deadline = deadlineOf(row);
    const status = crmTaskStatus(row.status);
    return {
        id: row.id,
        key: row.key,
        title: row.title,
        description: row.description,
        status,
        version: row.version,
        dueVersion: row.dueVersion,
        deadline: deadlineJson(deadline),
        dueAt: row.dueAt,
        overdue: (status === 'TO_DO' || status === 'IN_PROGRESS') && isPastDeadline(row, now),
        accountId: row.links.find((l) => l.entityType === 'ACCOUNT')?.entityId ?? '',
        dealId: row.links.find((l) => l.entityType === 'DEAL')?.entityId ?? null,
        assigneeUserId: row.assigneeUserId,
        createdByUserId: row.createdByUserId,
        private: row.visibleToUserId !== null,
        completedAt: row.completedAt,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    };
}

async function recordDenial(ctx: RequestContext, entityId: string, reason: string): Promise<void> {
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.actorType ?? 'USER',
        entity: 'Task',
        entityId,
        action: 'AUTHZ_DENIED',
        requestId: ctx.requestId,
        detailsJson: { category: 'access', event: 'authz_denied', reason },
        metadataJson: { role: ctx.role, reason },
    }).catch(() => undefined);
}

// ─── Input ──────────────────────────────────────────────────────────

/** A deadline as a caller states it: a calendar day, or an instant, each in a zone. */
export type CrmDeadlineInput =
    | { kind: 'DATE'; on: string; timeZone?: string | null }
    | { kind: 'TIME'; at: string | Date; timeZone?: string | null };

function deadlineFrom(input: CrmDeadlineInput | null | undefined): TaskDeadline | null {
    if (!input) return null;
    const zone = input.timeZone == null ? CRM_DEFAULT_TIME_ZONE : canonicalTimeZone(input.timeZone);
    if (!zone) throw badRequest('That is not a time zone.', { reason: 'CRM_TASK_TIME_ZONE' });
    if (input.kind === 'DATE') {
        if (!parseLocalDate(input.on)) throw badRequest('That is not a calendar day.', { reason: 'CRM_TASK_DUE_DATE' });
        return { kind: 'DATE', on: input.on, timeZone: zone };
    }
    const at = input.at instanceof Date ? input.at : new Date(input.at);
    if (Number.isNaN(at.getTime())) throw badRequest('That is not a time.', { reason: 'CRM_TASK_DUE_TIME' });
    return { kind: 'TIME', at, timeZone: zone };
}

function taskTitle(value: string | null | undefined): string {
    const title = (crmText(value) ?? '').replace(/\s+/g, ' ');
    if (!title) throw badRequest('A task needs a title.', { reason: 'CRM_TASK_TITLE_REQUIRED' });
    if (title.length > CRM_TASK_TITLE_MAX) {
        throw badRequest('The title is too long.', { reason: 'CRM_TASK_TITLE_TOO_LONG', max: CRM_TASK_TITLE_MAX });
    }
    return title;
}

function sameDeadline(a: TaskDeadline | null, b: TaskDeadline | null): boolean {
    return JSON.stringify(deadlineJson(a)) === JSON.stringify(deadlineJson(b));
}

// ─── Records ────────────────────────────────────────────────────────

/** The account a task is about, as its visibility decides who may see the task. */
export interface CrmTaskAccountScope {
    id: string;
    visibility: CrmRecordVisibility;
    ownerUserId: string | null;
}
type AccountScope = CrmTaskAccountScope;

async function readVisibleAccount(db: PrismaTx, ctx: RequestContext, accountId: string): Promise<AccountScope> {
    if (!isRecordId(accountId)) throw notFound('Account not found.', { reason: 'CRM_ACCOUNT_NOT_FOUND' });
    const row = await db.crmAccount.findFirst({
        where: { id: accountId, tenantId: ctx.tenantId, ...visibleRecordWhere(ctx) },
        select: { id: true, visibility: true, ownerUserId: true },
    });
    if (!row) throw notFound('Account not found.', { reason: 'CRM_ACCOUNT_NOT_FOUND' });
    return row;
}

/** A CRM task the caller may see, with the account it is about. */
async function readTask(db: PrismaTx, ctx: RequestContext, taskId: string): Promise<{ row: ModuleTaskRow; account: AccountScope }> {
    if (!isRecordId(taskId)) throw notFound('Task not found', { reason: 'MODULE_TASK_NOT_FOUND' });
    const row = await readModuleTaskInTx(db, ctx, 'CRM', taskId);
    const accountId = row.links.find((l) => l.entityType === 'ACCOUNT')?.entityId;
    if (!accountId) throw notFound('Task not found', { reason: 'MODULE_TASK_NOT_FOUND' });
    const account = await db.crmAccount.findFirst({
        where: { id: accountId, tenantId: ctx.tenantId, ...visibleRecordWhere(ctx) },
        select: { id: true, visibility: true, ownerUserId: true },
    });
    // A task about an account the caller cannot see is not theirs to know of.
    if (!account) throw notFound('Task not found', { reason: 'MODULE_TASK_NOT_FOUND' });
    return { row, account };
}

/** Whether the caller may work this task. */
export function mayWorkCrmTask(ctx: RequestContext, task: { assigneeUserId: string | null; createdByUserId: string }): boolean {
    if (!holdsCrmKey(ctx, 'accounts_manage')) return false;
    if (holdsCrmKey(ctx, 'team_manage')) return true;
    return task.assigneeUserId === null || task.assigneeUserId === ctx.userId || task.createdByUserId === ctx.userId;
}

async function assertMayWork(ctx: RequestContext, row: ModuleTaskRow, account: AccountScope): Promise<void> {
    if (account.visibility === 'PRIVATE' && account.ownerUserId !== ctx.userId) {
        await recordDenial(ctx, row.id, 'CRM_PRIVATE_RECORD');
        throw forbidden('Only the owner of a private record can change it.', { reason: 'CRM_PRIVATE_RECORD' });
    }
    if (!mayWorkCrmTask(ctx, row)) {
        await recordDenial(ctx, row.id, 'CRM_TASK_NOT_YOURS');
        throw forbidden('Only the task’s assignee, its creator or a sales manager can change this task.', {
            reason: 'CRM_TASK_NOT_YOURS',
        });
    }
}

/**
 * Who a task goes to. Yourself, or nobody, needs nothing more; anyone else
 * takes `crm.team_manage` and an ACTIVE member; a private account's task is
 * only ever its owner's.
 */
async function resolveAssignee(
    db: PrismaTx,
    ctx: RequestContext,
    entityId: string,
    account: AccountScope,
    requested: string | null,
): Promise<string | null> {
    if (account.visibility === 'PRIVATE' && requested !== account.ownerUserId) {
        throw badRequest('A task on a private record is its owner’s.', { reason: 'CRM_PRIVATE_TASK_ASSIGNEE' });
    }
    if (requested === null || requested === ctx.userId) return requested;
    if (!holdsCrmKey(ctx, 'team_manage')) {
        await recordDenial(ctx, entityId, 'CRM_TEAM_MANAGE_REQUIRED');
        throw forbidden('Only a sales manager can give a task to someone else.', { reason: 'CRM_TEAM_MANAGE_REQUIRED' });
    }
    await assertActiveMember(db, ctx, requested);
    return requested;
}

function staleTask(latest: CrmTaskView): ConflictError {
    return new ConflictError('This task was changed by someone else. Reload it and try again.', {
        reason: 'CRM_STALE_VERSION',
        entity: 'Task',
        currentVersion: latest.version,
        latest,
    });
}

/** The one timeline fact a command records, on the task's account. */
async function recordFact(
    db: PrismaTx,
    ctx: RequestContext,
    kind: 'TASK_CREATED' | 'TASK_COMPLETED' | 'TASK_REOPENED' | 'TASK_CANCELLED' | 'TASK_REASSIGNED' | 'TASK_RESCHEDULED',
    row: ModuleTaskRow,
    extra: Record<string, Prisma.InputJsonValue | null> = {},
): Promise<void> {
    const view = toView(row);
    await appendTimeline(db, ctx, {
        kind,
        accountId: view.accountId,
        data: {
            taskId: row.id,
            taskKey: row.key,
            taskVersion: row.version,
            dealId: view.dealId,
            ...extra,
        },
    });
}

// ─── Create ─────────────────────────────────────────────────────────

/**
 * Open a follow-up in the caller's transaction, once the caller has decided
 * the account it is about, the deal (at that account) and who it goes to:
 * `createCrmTask` after its checks, and CRM's idle-deal rule (P11.3a), which
 * checks its own author. It writes the task through the task engine, keyed by
 * `crm:<createKey>` when a key is given (the same input replays, any other is
 * 409 `CRM_TASK_KEY_REUSED`), and the account's one timeline fact. The caller
 * calls `moduleTasksChanged` after its transaction commits.
 */
export async function createCrmTaskInTx(
    db: PrismaTx,
    ctx: RequestContext,
    input: {
        account: CrmTaskAccountScope;
        dealId: string | null;
        title: string;
        description: string | null;
        assigneeUserId: string | null;
        deadline: TaskDeadline | null;
        createKey: string | null;
        /** Added to the timeline fact (an automation rule names itself). */
        timelineExtra?: Record<string, Prisma.InputJsonValue | null>;
    },
): Promise<{ task: ModuleTaskRow; replayed: boolean }> {
    const { account, dealId, title, description, assigneeUserId, deadline } = input;
    const createKey = input.createKey ? `crm:${input.createKey}` : null;
    const created = await createModuleTaskInTx(
        db,
        ctx,
        'CRM',
        {
            title,
            description,
            assigneeUserId,
            deadline,
            visibleToUserId: account.visibility === 'PRIVATE' ? account.ownerUserId : null,
            links: [
                { entityType: 'ACCOUNT', entityId: account.id },
                ...(dealId ? [{ entityType: 'DEAL' as const, entityId: dealId }] : []),
            ],
            createKey,
            createFingerprint: createKey
                ? moduleTaskFingerprint([
                      account.id,
                      dealId,
                      title,
                      description,
                      assigneeUserId,
                      JSON.stringify(deadlineJson(deadline)),
                  ])
                : null,
            auditEvent: 'crm_task_created',
        },
        'CRM_TASK_KEY_REUSED',
    );
    if (!created.replayed) {
        await recordFact(db, ctx, 'TASK_CREATED', created.task, {
            assigneeUserId: created.task.assigneeUserId,
            deadline: deadlineJson(deadlineOf(created.task)),
            ...(input.timelineExtra ?? {}),
        });
    }
    return created;
}

export interface CreateCrmTaskInput {
    accountId: string;
    dealId?: string | null;
    title: string;
    description?: string | null;
    /** Nobody named: the caller. `null`: nobody's yet (not on a private account). */
    assigneeUserId?: string | null;
    deadline?: CrmDeadlineInput | null;
    /** A retry of the same create with the same key returns the first task. */
    createKey?: string | null;
}

/** Open a follow-up on an account, and optionally on one of its deals. */
export async function createCrmTask(
    ctx: RequestContext,
    input: CreateCrmTaskInput,
): Promise<{ task: CrmTaskView; replayed: boolean }> {
    await assertCrm(ctx, 'accounts_manage', 'CrmAccount', isRecordId(input.accountId) ? input.accountId : '-');
    const title = taskTitle(input.title);
    const description = crmText(input.description);
    const deadline = deadlineFrom(input.deadline);
    if (input.createKey != null && !CRM_TASK_CREATE_KEY.test(input.createKey)) {
        throw badRequest('That is not a usable key.', { reason: 'CRM_TASK_CREATE_KEY' });
    }
    const created = await runInTenantContext(ctx, async (db) => {
        const account = await readVisibleAccount(db, ctx, input.accountId);
        if (account.visibility === 'PRIVATE' && account.ownerUserId !== ctx.userId) {
            await recordDenial(ctx, account.id, 'CRM_PRIVATE_RECORD');
            throw forbidden('Only the owner of a private record can change it.', { reason: 'CRM_PRIVATE_RECORD' });
        }
        const dealId = input.dealId ?? null;
        if (dealId !== null) {
            if (!isRecordId(dealId)) throw notFound('Deal not found.', { reason: 'CRM_DEAL_NOT_FOUND' });
            const deal = await db.crmDeal.findFirst({
                where: { id: dealId, tenantId: ctx.tenantId, ...visibleDealWhere(ctx) },
                select: { accountId: true },
            });
            if (!deal) throw notFound('Deal not found.', { reason: 'CRM_DEAL_NOT_FOUND' });
            if (deal.accountId !== account.id) {
                throw badRequest('That deal is at another account.', { reason: 'CRM_TASK_DEAL_NOT_AT_ACCOUNT' });
            }
        }
        const requested = input.assigneeUserId === undefined ? (ctx.userId ?? null) : input.assigneeUserId;
        const assigneeUserId = await resolveAssignee(db, ctx, account.id, account, requested);
        const { task, replayed } = await createCrmTaskInTx(db, ctx, {
            account,
            dealId,
            title,
            description,
            assigneeUserId,
            deadline,
            createKey: input.createKey ?? null,
        });
        return { task: toView(task), replayed };
    });
    if (!created.replayed) await moduleTasksChanged(ctx);
    return created;
}

/** A follow-up an agent proposes, as the review queue stores it. */
export interface CrmTaskProposalTarget {
    account: { id: string; name: string };
    deal: { id: string; name: string } | null;
    title: string;
    description: string | null;
    /** The deadline as stated, its zone made canonical, or `null`. */
    due: { kind: 'DATE'; on: string; timeZone: string } | { kind: 'TIME'; at: string; timeZone: string } | null;
}

/**
 * Read and check a follow-up an agent proposes (Inflect Business P11.3c3),
 * under the proposer's own context, before it joins the review queue: the
 * account and deal as the proposer may see them, the title, text and deadline
 * as `createCrmTask` would take them, and the names the reviewer is shown.
 * Nothing is written.
 *
 * A private account is refused: a proposal is read by every reviewer of the
 * workspace's queue, and a private record is its owner's alone. Approving the
 * proposal asks this again as the approver (`approving`), before the approval is
 * recorded, and then runs `createCrmTask`, which asks every check again. An
 * account made private since is then theirs to act on where they may see it.
 *
 * It reads, so it asks `crm.view`. An agent's key holds `crm:read` and no scope
 * that writes; `crm.accounts_manage` is asked of the person the agent acts for
 * by the tool, and of the approver by the queue.
 */
export async function readCrmTaskProposalTarget(
    ctx: RequestContext,
    input: { accountId: string; dealId?: string | null; title: string; description?: string | null; deadline?: CrmDeadlineInput | null },
    { approving = false }: { approving?: boolean } = {},
): Promise<CrmTaskProposalTarget> {
    await assertCrm(ctx, 'view', 'CrmAccount', isRecordId(input.accountId) ? input.accountId : '-');
    const title = taskTitle(input.title);
    const description = crmText(input.description);
    const deadline = deadlineFrom(input.deadline);
    return runInTenantReadContext(ctx, async (db) => {
        if (!isRecordId(input.accountId)) throw notFound('Account not found.', { reason: 'CRM_ACCOUNT_NOT_FOUND' });
        const account = await db.crmAccount.findFirst({
            where: { id: input.accountId, tenantId: ctx.tenantId, ...visibleRecordWhere(ctx) },
            select: { id: true, name: true, visibility: true },
        });
        if (!account) throw notFound('Account not found.', { reason: 'CRM_ACCOUNT_NOT_FOUND' });
        if (account.visibility === 'PRIVATE' && !approving) {
            throw forbidden('A private account cannot be named in a proposal.', { reason: 'CRM_PROPOSAL_NEEDS_TEAM_ACCOUNT' });
        }
        let deal: CrmTaskProposalTarget['deal'] = null;
        const dealId = input.dealId ?? null;
        if (dealId !== null) {
            if (!isRecordId(dealId)) throw notFound('Deal not found.', { reason: 'CRM_DEAL_NOT_FOUND' });
            const row = await db.crmDeal.findFirst({
                where: { id: dealId, tenantId: ctx.tenantId, ...visibleDealWhere(ctx) },
                select: { id: true, title: true, accountId: true },
            });
            if (!row) throw notFound('Deal not found.', { reason: 'CRM_DEAL_NOT_FOUND' });
            if (row.accountId !== account.id) {
                throw badRequest('That deal is at another account.', { reason: 'CRM_TASK_DEAL_NOT_AT_ACCOUNT' });
            }
            deal = { id: row.id, name: row.title };
        }
        const due: CrmTaskProposalTarget['due'] = deadline === null
            ? null
            : deadline.kind === 'DATE'
                ? { kind: 'DATE', on: deadline.on, timeZone: deadline.timeZone }
                : { kind: 'TIME', at: deadline.at.toISOString(), timeZone: deadline.timeZone };
        return { account: { id: account.id, name: account.name }, deal, title, description, due };
    });
}

// ─── Commands ───────────────────────────────────────────────────────

export interface CrmTaskCommandResult {
    task: CrmTaskView;
    /** Already where the command asked: nothing changed and nothing was recorded. */
    replayed: boolean;
}

interface Command {
    /** The task is already where the command asks: answer it as it is. */
    alreadyDone(row: ModuleTaskRow): boolean;
    /** Refuse a command that cannot apply to the task as it is. */
    refuse?(row: ModuleTaskRow): void;
    change(row: ModuleTaskRow, db: PrismaTx, account: AccountScope): Promise<ModuleTaskChange> | ModuleTaskChange;
    /** The timeline fact, if the command records one, from the task before and after. */
    fact?: {
        kind: 'TASK_COMPLETED' | 'TASK_REOPENED' | 'TASK_CANCELLED' | 'TASK_REASSIGNED' | 'TASK_RESCHEDULED';
        data(before: ModuleTaskRow, after: ModuleTaskRow): Record<string, Prisma.InputJsonValue | null>;
    };
    audit: { action: string; event: string; verb: string; targetUserId?: (after: ModuleTaskRow) => string | null };
}

async function runCommand(
    ctx: RequestContext,
    taskId: string,
    expectedVersion: number,
    command: Command,
): Promise<CrmTaskCommandResult> {
    await assertCrm(ctx, 'accounts_manage', 'Task', isRecordId(taskId) ? taskId : '-');
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
        throw badRequest('Name the version of the task you read.', { reason: 'CRM_TASK_VERSION_REQUIRED' });
    }
    const result = await runInTenantContext(ctx, async (db): Promise<CrmTaskCommandResult> => {
        const { row, account } = await readTask(db, ctx, taskId);
        await assertMayWork(ctx, row, account);
        if (command.alreadyDone(row)) return { task: toView(row), replayed: true };
        if (row.version !== expectedVersion) throw staleTask(toView(row));
        command.refuse?.(row);
        const change = await command.change(row, db, account);
        const after = await changeModuleTaskInTx(db, ctx, 'CRM', row.id, expectedVersion, change);
        if (!after) {
            // Another change came first. If it put the task where this command
            // asks (a second completion racing the first), answer that.
            const latest = await readModuleTaskInTx(db, ctx, 'CRM', row.id);
            if (command.alreadyDone(latest)) return { task: toView(latest), replayed: true };
            throw staleTask(toView(latest));
        }
        if (command.fact) await recordFact(db, ctx, command.fact.kind, after, command.fact.data(row, after));
        const targetUserId = command.audit.targetUserId?.(after) ?? null;
        await logEvent(db, ctx, {
            action: command.audit.action,
            entityType: 'Task',
            entityId: after.id,
            details: `Task ${after.key ?? after.id} ${command.audit.verb}`,
            detailsJson: {
                category: 'custom',
                event: command.audit.event,
                sourceModule: 'CRM',
                version: after.version,
                ...(targetUserId ? { targetUserId } : {}),
            },
        });
        return { task: toView(after), replayed: false };
    });
    // The legacy task list and its counts see the change at their next read.
    if (!result.replayed) await moduleTasksChanged(ctx);
    return result;
}

function refuseUnlessOpen(row: ModuleTaskRow): void {
    if (!isOpen(row.status)) {
        throw new ConflictError('This task is done or cancelled. Reopen it first.', { reason: 'CRM_TASK_NOT_OPEN' });
    }
}

/** To do → In progress. */
export async function startCrmTask(ctx: RequestContext, taskId: string, expectedVersion: number): Promise<CrmTaskCommandResult> {
    return runCommand(ctx, taskId, expectedVersion, {
        alreadyDone: (row) => row.status === 'IN_PROGRESS',
        refuse: refuseUnlessOpen,
        change: () => ({ status: 'IN_PROGRESS' }),
        audit: { action: 'CRM_TASK_STARTED', event: 'crm_task_started', verb: 'started' },
    });
}

/**
 * Mark a task done, at the time the person says it was done (not ahead of the
 * server's clock), or now. A done task stays done: completing it again
 * records nothing.
 */
export async function completeCrmTask(
    ctx: RequestContext,
    taskId: string,
    input: { expectedVersion: number; completedAt?: string | Date | null },
): Promise<CrmTaskCommandResult> {
    const now = new Date();
    let completedAt = now;
    if (input.completedAt != null) {
        completedAt = input.completedAt instanceof Date ? input.completedAt : new Date(input.completedAt);
        if (Number.isNaN(completedAt.getTime())) {
            throw badRequest('That is not a time.', { reason: 'CRM_TASK_COMPLETED_AT' });
        }
        if (completedAt.getTime() > now.getTime() + COMPLETION_CLOCK_SKEW_MS) {
            throw badRequest('A task cannot be done in the future.', { reason: 'CRM_TASK_COMPLETED_IN_FUTURE' });
        }
    }
    return runCommand(ctx, taskId, input.expectedVersion, {
        alreadyDone: (row) => DONE_STATUSES.includes(row.status),
        refuse: (row) => {
            if (row.status === 'CANCELED') {
                throw new ConflictError('This task is done or cancelled. Reopen it first.', { reason: 'CRM_TASK_NOT_OPEN' });
            }
        },
        change: () => ({ status: 'CLOSED', completedAt }),
        fact: { kind: 'TASK_COMPLETED', data: (_b, after) => ({ completedAt: (after.completedAt ?? completedAt).toISOString() }) },
        audit: { action: 'CRM_TASK_COMPLETED', event: 'crm_task_completed', verb: 'completed' },
    });
}

/** Done or Cancelled → To do. */
export async function reopenCrmTask(ctx: RequestContext, taskId: string, expectedVersion: number): Promise<CrmTaskCommandResult> {
    return runCommand(ctx, taskId, expectedVersion, {
        alreadyDone: (row) => isOpen(row.status),
        change: () => ({ status: 'OPEN', completedAt: null }),
        fact: { kind: 'TASK_REOPENED', data: (before) => ({ from: crmTaskStatus(before.status) }) },
        audit: { action: 'CRM_TASK_REOPENED', event: 'crm_task_reopened', verb: 'reopened' },
    });
}

/** To do or In progress → Cancelled. A done task is reopened first. */
export async function cancelCrmTask(ctx: RequestContext, taskId: string, expectedVersion: number): Promise<CrmTaskCommandResult> {
    return runCommand(ctx, taskId, expectedVersion, {
        alreadyDone: (row) => row.status === 'CANCELED',
        refuse: refuseUnlessOpen,
        change: () => ({ status: 'CANCELED' }),
        fact: { kind: 'TASK_CANCELLED', data: () => ({}) },
        audit: { action: 'CRM_TASK_CANCELLED', event: 'crm_task_cancelled', verb: 'cancelled' },
    });
}

/**
 * Give an open task to someone (yourself, nobody, or, as a sales manager,
 * any active member). Taking somebody else's task is a sales manager's.
 */
export async function reassignCrmTask(
    ctx: RequestContext,
    taskId: string,
    input: { expectedVersion: number; assigneeUserId: string | null },
): Promise<CrmTaskCommandResult> {
    return runCommand(ctx, taskId, input.expectedVersion, {
        alreadyDone: (row) => row.assigneeUserId === input.assigneeUserId,
        refuse: refuseUnlessOpen,
        change: async (row, db, account) => ({
            assigneeUserId: await resolveAssignee(db, ctx, row.id, account, input.assigneeUserId),
        }),
        fact: {
            kind: 'TASK_REASSIGNED',
            data: (before, after) => ({ fromAssigneeUserId: before.assigneeUserId, assigneeUserId: after.assigneeUserId }),
        },
        audit: { action: 'CRM_TASK_REASSIGNED', event: 'crm_task_reassigned', verb: 'reassigned', targetUserId: (after) => after.assigneeUserId },
    });
}

/** Move an open task's deadline, or take it away. A new deadline is a new due version. */
export async function rescheduleCrmTask(
    ctx: RequestContext,
    taskId: string,
    input: { expectedVersion: number; deadline: CrmDeadlineInput | null },
): Promise<CrmTaskCommandResult> {
    const deadline = deadlineFrom(input.deadline);
    return runCommand(ctx, taskId, input.expectedVersion, {
        alreadyDone: (row) => sameDeadline(deadlineOf(row), deadline),
        refuse: refuseUnlessOpen,
        change: () => ({ deadline }),
        fact: {
            kind: 'TASK_RESCHEDULED',
            data: (before, after) => ({
                from: deadlineJson(deadlineOf(before)),
                deadline: deadlineJson(deadlineOf(after)),
                dueVersion: after.dueVersion,
            }),
        },
        audit: { action: 'CRM_TASK_RESCHEDULED', event: 'crm_task_rescheduled', verb: 'rescheduled' },
    });
}

/** Change a task's title or description. Recorded in the audit trail, not on the timeline. */
export async function editCrmTask(
    ctx: RequestContext,
    taskId: string,
    input: { expectedVersion: number; title?: string; description?: string | null },
): Promise<CrmTaskCommandResult> {
    const title = input.title === undefined ? undefined : taskTitle(input.title);
    const description = input.description === undefined ? undefined : crmText(input.description);
    return runCommand(ctx, taskId, input.expectedVersion, {
        alreadyDone: (row) =>
            (title === undefined || row.title === title) && (description === undefined || row.description === description),
        change: () => ({ ...(title !== undefined ? { title } : {}), ...(description !== undefined ? { description } : {}) }),
        audit: { action: 'CRM_TASK_EDITED', event: 'crm_task_edited', verb: 'edited' },
    });
}

// ─── Account visibility ─────────────────────────────────────────────

/**
 * Keep an account's tasks readable by exactly who may read the account, in
 * the account change's own transaction. Private: the owner is the only
 * reader, and every open task goes to them (one `TASK_REASSIGNED` fact each),
 * so nobody keeps a task they can no longer read. Team: every CRM reader.
 */
export async function syncCrmAccountTaskReaders(
    db: PrismaTx,
    ctx: RequestContext,
    account: AccountScope,
): Promise<void> {
    const about = { entityType: 'ACCOUNT' as const, entityId: account.id };
    if (account.visibility === 'TEAM' || !account.ownerUserId) {
        await setModuleTaskReaderInTx(db, ctx, 'CRM', about, null);
        return;
    }
    await setModuleTaskReaderInTx(db, ctx, 'CRM', about, account.ownerUserId);
    const moved = await reassignOpenModuleTasksInTx(db, ctx, 'CRM', about, account.ownerUserId, OPEN_STATUSES);
    if (moved.length === 0) return;
    await db.crmTimelineEvent.createMany({
        data: moved.map((t) => ({
            tenantId: ctx.tenantId,
            kind: 'TASK_REASSIGNED' as const,
            accountId: account.id,
            actorUserId: ctx.userId ?? null,
            dataJson: {
                taskId: t.id,
                taskVersion: t.version,
                fromAssigneeUserId: t.fromAssigneeUserId,
                assigneeUserId: account.ownerUserId,
                cause: 'ACCOUNT_MADE_PRIVATE',
            },
        })),
    });
}

/**
 * Give an account's open tasks to its new owner when a sales manager hands
 * over the records of an owner who left (owner decision, 2027-01-01), in the
 * handover's own transaction: one `TASK_REASSIGNED` fact each, caused by
 * `OWNER_LEFT`. The caller has already released the tasks from the departed
 * owner (`crm_release_departed_owner_tasks`) and gives them their one reader
 * afterwards (`crm_keep_handed_over_tasks_private`), because the task row
 * policy lets nobody but the reader point a task at somebody else. Answers
 * how many moved.
 */
export async function handOverCrmAccountTasksInTx(
    db: PrismaTx,
    ctx: RequestContext,
    accountId: string,
    toUserId: string,
): Promise<number> {
    const about = { entityType: 'ACCOUNT' as const, entityId: accountId };
    const moved = await reassignOpenModuleTasksInTx(db, ctx, 'CRM', about, toUserId, OPEN_STATUSES);
    if (moved.length === 0) return 0;
    await db.crmTimelineEvent.createMany({
        data: moved.map((t) => ({
            tenantId: ctx.tenantId,
            kind: 'TASK_REASSIGNED' as const,
            accountId,
            actorUserId: ctx.userId ?? null,
            dataJson: {
                taskId: t.id,
                taskVersion: t.version,
                fromAssigneeUserId: t.fromAssigneeUserId,
                assigneeUserId: toUserId,
                cause: 'OWNER_LEFT',
            },
        })),
    });
    return moved.length;
}

// ─── Reads ──────────────────────────────────────────────────────────

/** A task as a list shows it to the caller: with its account's name and whether they may work it. */
export interface CrmTaskListItem extends CrmTaskView {
    accountName: string;
    /** The caller may change this task (the server asks the same again on every command). */
    canWork: boolean;
}

async function listItems(db: PrismaTx, ctx: RequestContext, views: CrmTaskView[]): Promise<CrmTaskListItem[]> {
    const ids = [...new Set(views.map((v) => v.accountId))];
    const accounts = ids.length
        ? await db.crmAccount.findMany({
              where: { id: { in: ids }, tenantId: ctx.tenantId, ...visibleRecordWhere(ctx) },
              select: { id: true, name: true },
              take: ids.length,
          })
        : [];
    const names = new Map(accounts.map((a) => [a.id, a.name]));
    return views.map((v) => ({ ...v, accountName: names.get(v.accountId) ?? '', canWork: mayWorkCrmTask(ctx, v) }));
}

/** One task the caller may see. */
export async function getCrmTask(ctx: RequestContext, taskId: string): Promise<CrmTaskListItem> {
    await assertCrm(ctx, 'view', 'Task', isRecordId(taskId) ? taskId : '-');
    return runInTenantReadContext(ctx, async (db) => (await listItems(db, ctx, [toView((await readTask(db, ctx, taskId)).row)]))[0]);
}

export type CrmTaskViewFilter = 'open' | 'today' | 'overdue' | 'done' | 'cancelled' | 'all';

export interface CrmTaskQuery {
    accountId?: string;
    dealId?: string;
    /** `me` (the default for My day), `unassigned`, or a member's id; absent for the team. */
    assignee?: 'me' | 'unassigned' | string;
    view?: CrmTaskViewFilter;
    /** The zone "today" is read in. */
    timeZone?: string | null;
    limit?: number;
    cursor?: string | null;
}

/**
 * The task engine query one CRM task view asks, for whom, at an instant read
 * in a zone. The task list and the sales report's overdue figure (P11.1) both
 * ask it, so the figure counts exactly the tasks the overdue list shows.
 */
export function crmTaskModuleQuery(
    ctx: RequestContext,
    query: { assignee?: CrmTaskQuery['assignee']; view: CrmTaskViewFilter },
    now: Date,
    zone: string,
): Omit<ModuleTaskQuery, 'about'> {
    const { view } = query;
    const statuses: readonly TaskStatus[] | undefined =
        view === 'done' ? DONE_STATUSES : view === 'cancelled' ? ['CANCELED'] : view === 'all' ? undefined : OPEN_STATUSES;
    const assigneeUserId =
        query.assignee === 'me' ? (ctx.userId ?? '-') : query.assignee === 'unassigned' ? null : query.assignee;
    return {
        ...(assigneeUserId !== undefined ? { assigneeUserId } : {}),
        statuses,
        ...(view === 'overdue' ? { overdueAt: now } : {}),
        ...(view === 'today'
            ? {
                  dueBefore: endOfLocalDay(localDateOf(now, zone), zone),
                  alsoCompleted: { statuses: DONE_STATUSES, since: startOfLocalDay(localDateOf(now, zone), zone) },
              }
            : {}),
    };
}

/**
 * Tasks the caller may see, soonest deadline first. `today` is My day: open
 * tasks due by the end of today in the caller's zone, overdue ones included,
 * and the tasks done since today began there; `overdue` is open tasks whose
 * deadline has passed, so a task leaves it the moment it is done.
 */
export async function listCrmTasks(
    ctx: RequestContext,
    query: CrmTaskQuery = {},
): Promise<{ items: CrmTaskListItem[]; nextCursor: string | null }> {
    await assertCrm(ctx, 'view', 'Task', '-');
    const take = pageSize(query.limit);
    const now = new Date();
    const view = query.view ?? 'open';
    const asked = query.timeZone == null ? null : canonicalTimeZone(query.timeZone);
    if (query.timeZone != null && !asked) throw badRequest('That is not a time zone.', { reason: 'CRM_TASK_TIME_ZONE' });
    return runInTenantReadContext(ctx, async (db) => {
        // A zone the request names wins; otherwise the person's own (P05.3,
        // Europe/Sofia until they choose another on the notifications page).
        const zone = asked ?? (await ownReminderTimeZone(db, ctx));
        if (query.accountId !== undefined) await readVisibleAccount(db, ctx, query.accountId);
        if (query.dealId !== undefined) {
            if (!isRecordId(query.dealId)) throw notFound('Deal not found.', { reason: 'CRM_DEAL_NOT_FOUND' });
            const deal = await db.crmDeal.findFirst({
                where: { id: query.dealId, tenantId: ctx.tenantId, ...visibleDealWhere(ctx) },
                select: { id: true },
            });
            if (!deal) throw notFound('Deal not found.', { reason: 'CRM_DEAL_NOT_FOUND' });
        }
        const about = query.dealId
            ? { entityType: 'DEAL' as const, entityId: query.dealId }
            : query.accountId
              ? { entityType: 'ACCOUNT' as const, entityId: query.accountId }
              : undefined;
        const rows = await listModuleTasksInTx(
            db,
            ctx,
            'CRM',
            { about, ...crmTaskModuleQuery(ctx, { assignee: query.assignee, view }, now, zone) },
            { take: take + 1, cursor: query.cursor && isRecordId(query.cursor) ? query.cursor : null },
        );
        const items = await listItems(db, ctx, rows.slice(0, take).map((r) => toView(r, now)));
        return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
    });
}

/** The earliest open task on an account the caller may see, or none. */
export async function nextCrmAccountTask(ctx: RequestContext, accountId: string): Promise<CrmTaskListItem | null> {
    const { items } = await listCrmTasks(ctx, { accountId, view: 'open', limit: 1 });
    return items[0] ?? null;
}
