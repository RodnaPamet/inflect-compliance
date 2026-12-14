/**
 * Send the module task reminders whose time has come (Inflect Business P05.3,
 * U23). Every minute.
 *
 * A `TaskReminder` row is written in the transaction of the task change that
 * makes it due, so it is the notice's outbox. This pass turns due rows into
 * in-app notices, deciding each one again, as the person it names:
 *
 *   held? ─ a member who reads the module? ─ [as them] lock the task, then the reminder
 *         ─ still PENDING, still theirs? ─ task open, same due version, assigned to them?
 *         ─ `dispatchDecision`: send now │ wait (quiet hours) │ decline (deadline passed)
 *         ─ write ONE Notification (dedupe key: task, due version, channel) ─ stamp SENT
 *
 * Rules, each one careless edit from being undone:
 *
 *   - **One notice per task, due version and channel.** The reminder row is
 *     locked FOR UPDATE and settled in the transaction that writes the notice,
 *     whose `dedupeKey` is the row's key, so two passes (a delayed duplicate
 *     job) write one notice between them.
 *   - **Only the current assignee, only the current due version.** A moved
 *     deadline is a new due version (the old row is DUE_MOVED); a reassignment
 *     re-points the row; a pass that finds the row now names somebody else
 *     leaves it for the next pass, which acts as that person.
 *   - **As the person, never as the workspace.** The pass reads the task under
 *     the recipient's own context (`resolveMemberContext`): their modules,
 *     their `crm.view`, their private tasks. A person who left, lost the read
 *     key or cannot see the task is SKIPPED, and is sent nothing.
 *   - **No late reminder.** A passed deadline is SKIPPED, whatever was planned.
 *   - **External email stays off.** Only IN_APP rows exist (a CHECK).
 *
 * Rollback: set `TASK_REMINDER_DISPATCH_ACTIVE` false (`lib/tasks/reminder-brake.ts`,
 * a leaf module so the recovery can be rehearsed in isolation). Task commands keep
 * working and keep writing reminder rows; nothing is sent. After the repair,
 * flip it back: `task-reminder-rebuild` re-derives every waiting row from the
 * current task versions, and a row whose deadline passed meanwhile is declined.
 */
import type { GrantedModule } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { runWithAuditContext } from '@/lib/audit-context';
import { runInTenantContext } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import { runJob } from '@/lib/observability/job-runner';
import { publishNotificationEvent } from '@/lib/notifications/notification-bus';
import { STOCK_NOTIFICATIONS, recordLabel, stockNotificationText } from '@/lib/notifications/stock-notifications';
import { GRANTED_MODULES, modulesReadableBy, type GrantedModuleId } from '@/lib/modules/gate';
import { GRANTED_MODULE_MANIFESTS } from '@/lib/modules/registry';
import { readHeldModulesByTenantIds } from '@/lib/server/module-grants.server';
import { deadlineOf } from '@/lib/tasks/deadline';
import { dispatchDecision } from '@/lib/tasks/reminder-schedule';
import { TASK_REMINDER_DISPATCH_ACTIVE } from '@/lib/tasks/reminder-brake';
import { isTerminalStatus } from '@/app-layer/domain/task-status';
import { resolveMemberContextWithReason } from '@/app-layer/context-system';
import type { RequestContext } from '@/app-layer/types';
import { bindModuleTaskWriter } from '../usecases/task-module-writer';
import {
    readReminderPreferences,
    reminderPreferenceOf,
    REMINDER_TASK_SELECT,
    TASK_REMINDER_CHANNEL,
    type TaskReminderOutcome,
} from '../usecases/task-reminders';
import { insertedNotificationIds } from '../notifications/inserted-ids';

/** The brake: false sends nothing (reminder rows are still written). It lives in a leaf module. */
export { TASK_REMINDER_DISPATCH_ACTIVE };
/** Due rows one pass decides. */
export const TASK_REMINDER_DISPATCH_LIMIT = 200;

export interface TaskReminderDispatchOptions {
    now?: Date;
    limit?: number;
    /** Restrict the pass to one workspace (an operator re-run). */
    tenantId?: string;
}

export interface TaskReminderDispatchResult {
    paused: boolean;
    sent: number;
    deferred: number;
    cancelled: number;
    skipped: number;
    /** Rows left for a later pass: settled elsewhere, re-pointed, or a pass that failed. */
    left: number;
    failed: number;
}

interface DueRow {
    id: string;
    tenantId: string;
    taskId: string;
    dueVersion: number;
    sourceModule: GrantedModule;
    recipientUserId: string;
}

type Outcome =
    | { kind: 'sent'; userId: string; tenantId: string; event: Parameters<typeof publishNotificationEvent>[2] | null }
    | { kind: 'deferred' }
    | { kind: 'cancelled' }
    | { kind: 'skipped' }
    | { kind: 'left' };

/** The notice's dedupe key: the reminder's own key, so a second pass writes nothing. */
export function taskReminderDedupeKey(tenantId: string, taskId: string, dueVersion: number): string {
    return `${tenantId}:TASK_REMINDER:${taskId}:${dueVersion}:${TASK_REMINDER_CHANNEL}`;
}

/** Where the notice opens the task: its module's task page. */
export function taskReminderLink(tenantSlug: string, moduleId: GrantedModuleId, taskId: string): string {
    const page = GRANTED_MODULE_MANIFESTS[moduleId].taskPage;
    return page ? `/t/${tenantSlug}/${page}?task=${encodeURIComponent(taskId)}` : `/t/${tenantSlug}/tasks/${encodeURIComponent(taskId)}`;
}

/**
 * Settle a waiting row with the owning client, when no person's context can
 * reach it (the module is not held, the recipient left or cannot see the
 * task). Conditional on the row as it was read, and attributed to this job
 * in the audit trail.
 */
async function declineByOwner(row: DueRow, status: 'SKIPPED' | 'CANCELLED', outcome: TaskReminderOutcome, now: Date): Promise<Outcome> {
    const settled = await runWithAuditContext(
        { tenantId: row.tenantId, requestId: 'job:task-reminder-dispatch', source: 'task-reminder-dispatch' },
        () =>
            prisma.taskReminder.updateMany({
                where: { id: row.id, status: 'PENDING', recipientUserId: row.recipientUserId },
                data: { status, outcome, settledAt: now },
            }),
    );
    if (settled.count === 0) return { kind: 'left' };
    return status === 'SKIPPED' ? { kind: 'skipped' } : { kind: 'cancelled' };
}

/**
 * A row whose recipient this pass cannot act as (they left, lost the read key
 * or cannot see the task) may be a row the sync never re-pointed: when the
 * task is now somebody else's, hand the row to them, at once, as
 * `dispatchOne` does for a recipient it can reach, and the next pass acts as
 * them. Declined only when the task is still that recipient's, or nobody's.
 * Before the P05.H review this declined the row outright, and the task's
 * current assignee was not reminded of that due version.
 */
async function handOnOrDecline(row: DueRow, outcome: TaskReminderOutcome, now: Date): Promise<Outcome> {
    const handedOn = await runWithAuditContext(
        { tenantId: row.tenantId, requestId: 'job:task-reminder-dispatch', source: 'task-reminder-dispatch' },
        async () => {
            const task = await prisma.task.findFirst({
                where: { id: row.taskId, tenantId: row.tenantId, sourceModule: row.sourceModule, deletedAt: null },
                select: { assigneeUserId: true, status: true },
            });
            const assignee = task && !isTerminalStatus(task.status) ? task.assigneeUserId : null;
            if (!assignee || assignee === row.recipientUserId) return false;
            await prisma.taskReminder.updateMany({
                where: { id: row.id, status: 'PENDING', recipientUserId: row.recipientUserId },
                data: { recipientUserId: assignee, fireAt: now },
            });
            return true;
        },
    );
    return handedOn ? { kind: 'left' } : declineByOwner(row, 'SKIPPED', outcome, now);
}

/** Decide and act on one due row, as its recipient. */
async function dispatchOne(row: DueRow, ctx: RequestContext, now: Date): Promise<Outcome> {
    const moduleId = row.sourceModule as GrantedModuleId;
    const outcome = await runInTenantContext(ctx, async (db): Promise<Outcome | { kind: 'invisible' }> => {
        await bindModuleTaskWriter(db, ctx, moduleId);
        // Task first, then the reminder: the order every writer locks them in.
        const visible = await db.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM "Task" WHERE "id" = ${row.taskId} AND "tenantId" = ${row.tenantId} FOR SHARE`;
        if (visible.length === 0) return { kind: 'invisible' };
        const locked = await db.$queryRaw<Array<{ status: string; recipientUserId: string; dueVersion: number }>>`
            SELECT "status"::text AS "status", "recipientUserId", "dueVersion"
              FROM "TaskReminder" WHERE "id" = ${row.id} FOR UPDATE`;
        const reminder = locked[0];
        // Settled by another pass, or re-pointed to somebody else meanwhile:
        // the next pass acts as them.
        if (!reminder || reminder.status !== 'PENDING' || reminder.recipientUserId !== ctx.userId) return { kind: 'left' };

        const cancel = async (code: TaskReminderOutcome, status: 'CANCELLED' | 'SKIPPED' = 'CANCELLED'): Promise<Outcome> => {
            await db.taskReminder.updateMany({
                where: { id: row.id, status: 'PENDING' },
                data: { status, outcome: code, settledAt: now },
            });
            return status === 'SKIPPED' ? { kind: 'skipped' } : { kind: 'cancelled' };
        };

        const task = await db.task.findFirst({
            where: { id: row.taskId, tenantId: row.tenantId, sourceModule: row.sourceModule },
            select: { ...REMINDER_TASK_SELECT, key: true, title: true },
        });
        if (!task || task.deletedAt || isTerminalStatus(task.status)) return cancel('TASK_CLOSED');
        if (task.dueVersion !== reminder.dueVersion) return cancel('DUE_MOVED');
        if (task.assigneeUserId !== reminder.recipientUserId) {
            // The sync re-points a row whenever the assignee changes, so this is
            // a row it never reached: give it to the current assignee, at once.
            if (!task.assigneeUserId) return cancel('NO_ASSIGNEE');
            await db.taskReminder.updateMany({
                where: { id: row.id, status: 'PENDING' },
                data: { recipientUserId: task.assigneeUserId, fireAt: now },
            });
            return { kind: 'left' };
        }
        const deadline = deadlineOf(task);
        if (!deadline) return cancel('NO_DEADLINE');
        const preference =
            (await readReminderPreferences(db, row.tenantId, [reminder.recipientUserId])).get(reminder.recipientUserId) ??
            reminderPreferenceOf(null);
        const decision = dispatchDecision(deadline, preference, now);
        if ('skip' in decision) return cancel(decision.skip, 'SKIPPED');
        if ('wait' in decision) {
            await db.taskReminder.updateMany({ where: { id: row.id, status: 'PENDING' }, data: { fireAt: decision.wait } });
            return { kind: 'deferred' };
        }

        const sentence = STOCK_NOTIFICATIONS[decision.send];
        const notice = {
            tenantId: row.tenantId,
            userId: reminder.recipientUserId,
            type: 'TASK_DUE' as const,
            title: sentence.title,
            message: stockNotificationText(decision.send, { label: recordLabel(task.title, task.key) }),
            linkUrl: taskReminderLink(ctx.tenantSlug ?? row.tenantId, moduleId, row.taskId),
            dedupeKey: taskReminderDedupeKey(row.tenantId, row.taskId, reminder.dueVersion),
            sourceModule: row.sourceModule,
        };
        await db.notification.createMany({ data: [notice], skipDuplicates: true });
        const written = (await insertedNotificationIds(db, row.tenantId, [notice.dedupeKey])).get(notice.dedupeKey);
        await db.taskReminder.updateMany({
            where: { id: row.id, status: 'PENDING' },
            data: { status: 'SENT', settledAt: now, notificationId: written?.id ?? null, outcome: null },
        });
        return {
            kind: 'sent',
            userId: notice.userId,
            tenantId: row.tenantId,
            // No id read back: the notice is written, and the next list fetch shows it.
            event: written ? {
                id: written.id,
                type: notice.type,
                title: notice.title,
                message: notice.message,
                read: false,
                linkUrl: notice.linkUrl,
                createdAt: written.createdAt.toISOString(),
            } : null,
        };
    });
    // The recipient cannot see the task (private to somebody else): neither
    // can their context see its reminder, so it is declined by the owner.
    if (outcome.kind === 'invisible') return handOnOrDecline(row, 'RECIPIENT_CANNOT_SEE', now);
    return outcome;
}

/** One pass. */
export async function dispatchTaskReminders(options: TaskReminderDispatchOptions = {}): Promise<TaskReminderDispatchResult> {
    const result: TaskReminderDispatchResult = {
        paused: false,
        sent: 0,
        deferred: 0,
        cancelled: 0,
        skipped: 0,
        left: 0,
        failed: 0,
    };
    if (!TASK_REMINDER_DISPATCH_ACTIVE) return { ...result, paused: true };
    const now = options.now ?? new Date();
    const due: DueRow[] = await prisma.taskReminder.findMany({
        where: {
            status: 'PENDING',
            channel: TASK_REMINDER_CHANNEL,
            fireAt: { lte: now },
            sourceModule: { in: GRANTED_MODULES as GrantedModule[] },
            ...(options.tenantId ? { tenantId: options.tenantId } : {}),
        },
        orderBy: [{ fireAt: 'asc' }, { id: 'asc' }],
        take: options.limit ?? TASK_REMINDER_DISPATCH_LIMIT,
        select: { id: true, tenantId: true, taskId: true, dueVersion: true, sourceModule: true, recipientUserId: true },
    });
    if (due.length === 0) return result;

    const held = await readHeldModulesByTenantIds(due.map((r) => r.tenantId));
    const contexts = new Map<string, Awaited<ReturnType<typeof resolveMemberContextWithReason>>>();

    for (const row of due) {
        try {
            let outcome: Outcome;
            const moduleId = row.sourceModule as GrantedModuleId;
            if (!(held.get(row.tenantId) ?? []).includes(moduleId)) {
                outcome = await declineByOwner(row, 'SKIPPED', 'MODULE_NOT_HELD', now);
            } else {
                const cacheKey = `${row.tenantId}:${row.recipientUserId}`;
                let resolved = contexts.get(cacheKey);
                if (!resolved) {
                    resolved = await resolveMemberContextWithReason({
                        tenantId: row.tenantId,
                        userId: row.recipientUserId,
                        job: 'task-reminder-dispatch',
                    });
                    contexts.set(cacheKey, resolved);
                }
                if (!resolved.ok) {
                    outcome = await handOnOrDecline(row, 'RECIPIENT_NOT_MEMBER', now);
                } else if (!modulesReadableBy(resolved.ctx.heldModules, resolved.ctx.appPermissions).includes(moduleId)) {
                    outcome = await handOnOrDecline(row, 'RECIPIENT_CANNOT_READ', now);
                } else {
                    outcome = await dispatchOne(row, resolved.ctx, now);
                }
            }
            if (outcome.kind === 'sent') {
                result.sent++;
                // After the commit, never before: a rolled-back notice is never pushed.
                if (outcome.event) publishNotificationEvent(outcome.tenantId, outcome.userId, outcome.event);
            } else {
                result[outcome.kind]++;
            }
        } catch (err) {
            result.failed++;
            logger.warn('task reminders: one reminder failed, left for the next pass', {
                component: 'job',
                taskReminderId: row.id,
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
    return result;
}

/** The scheduled entry point. */
export async function runTaskReminderDispatch(options: TaskReminderDispatchOptions = {}): Promise<TaskReminderDispatchResult> {
    return runJob('task-reminder-dispatch', async () => {
        const result = await dispatchTaskReminders(options);
        if (result.sent + result.cancelled + result.skipped + result.failed > 0) {
            logger.info('task reminders dispatched', { component: 'job', ...result });
        }
        return result;
    });
}
