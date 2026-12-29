/**
 * A module task's deadline reminders (Inflect Business P05.3, U23).
 *
 * The task engine is the glue across modules, so its reminders are the
 * engine's, never a module's: a module's task commands reach them through the
 * Platform writer (`task-module.ts`), which calls `syncModuleTaskRemindersInTx`
 * at the end of every primitive, in the module's own transaction. So the task
 * change, the module's timeline fact, its audit row and the reminder row (the
 * notice's outbox) commit together, or none does.
 *
 * One row per task, due version and channel (IN_APP only; a CHECK refuses
 * EMAIL). The sync keeps that row true of the task as it now is:
 *
 *   open, a deadline still ahead, an assignee who may see it  →  PENDING at `planReminder`'s time
 *   closed, unassigned, no deadline, passed, quiet hours       →  a PENDING row is CANCELLED with the code
 *   the deadline moved (a new due version)                     →  the old version's PENDING row is CANCELLED
 *   already SENT                                               →  left alone: one notice per due version
 *
 * The dispatcher (`jobs/task-reminder-dispatch.ts`) decides again when the
 * row is due, as the person it names, so a row the sync could not reach (a
 * person removed from the workspace, a module withdrawn) still sends nothing
 * wrong. The daily rebuild (`jobs/task-reminder-rebuild.ts`) re-derives every
 * pending row from the current task versions (and is the rollback's repair).
 *
 * The person's zone and quiet hours are `UserNotificationPreference`'s,
 * written only by `setTaskReminderPreferences`, by the person themselves.
 */
import type { GrantedModule, Prisma, TaskStatus } from '@prisma/client';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, forbidden } from '@/lib/errors/types';
import { MODULE_ROW_READ_KEYS, modulesReadableBy, type GrantedModuleId } from '@/lib/modules/gate';
import { canonicalTimeZone, deadlineOf, type StoredDeadline } from '@/lib/tasks/deadline';
import {
    DEFAULT_REMINDER_TIME_ZONE,
    isMinuteOfDay,
    planReminder,
    quietHoursOf,
    type QuietHours,
    type ReminderPreference,
} from '@/lib/tasks/reminder-schedule';
import { isTerminalStatus } from '@/app-layer/domain/task-status';
import { assertCanRead } from '../policies/common';
import { logEvent } from '../events/audit';
import type { RequestContext } from '../types';
import { bindModuleTaskWriter } from './task-module-writer';

/** Why a reminder was withdrawn or declined: the row's `outcome`. */
export type TaskReminderOutcome =
    | 'TASK_CLOSED'
    | 'NO_DEADLINE'
    | 'NO_ASSIGNEE'
    | 'RECIPIENT_CANNOT_SEE'
    | 'RECIPIENT_CANNOT_READ'
    | 'RECIPIENT_NOT_MEMBER'
    | 'MODULE_NOT_HELD'
    | 'DUE_MOVED'
    | 'DEADLINE_PASSED'
    | 'QUIET_HOURS';

/** The only channel written: external email stays off (a CHECK holds it). */
export const TASK_REMINDER_CHANNEL = 'IN_APP' as const;

/** The task columns a reminder is planned from. */
export const REMINDER_TASK_SELECT = {
    id: true,
    status: true,
    deletedAt: true,
    dueAt: true,
    dueOn: true,
    dueTimeZone: true,
    dueVersion: true,
    assigneeUserId: true,
    visibleToUserId: true,
    sourceModule: true,
} as const satisfies Prisma.TaskSelect;

export interface ReminderTaskRow extends StoredDeadline {
    id: string;
    status: TaskStatus;
    deletedAt: Date | null;
    dueVersion: number;
    assigneeUserId: string | null;
    visibleToUserId: string | null;
}

/** What the task, as it now is, asks of its current due version's reminder. */
export type ReminderTarget =
    | { kind: 'PENDING'; recipientUserId: string; fireAt: Date }
    | { kind: 'NONE'; outcome: TaskReminderOutcome };

/** The reminder a task asks for, decided at `now` (pure). */
export function reminderTargetOf(
    task: ReminderTaskRow,
    preferenceOf: (userId: string) => ReminderPreference,
    now: Date,
): ReminderTarget {
    if (task.deletedAt || isTerminalStatus(task.status)) return { kind: 'NONE', outcome: 'TASK_CLOSED' };
    const deadline = deadlineOf(task);
    if (!deadline) return { kind: 'NONE', outcome: 'NO_DEADLINE' };
    if (!task.assigneeUserId) return { kind: 'NONE', outcome: 'NO_ASSIGNEE' };
    if (task.visibleToUserId && task.visibleToUserId !== task.assigneeUserId) {
        return { kind: 'NONE', outcome: 'RECIPIENT_CANNOT_SEE' };
    }
    const plan = planReminder(deadline, preferenceOf(task.assigneeUserId), now);
    if ('skip' in plan) return { kind: 'NONE', outcome: plan.skip };
    return { kind: 'PENDING', recipientUserId: task.assigneeUserId, fireAt: plan.fireAt };
}

/** A person's zone and quiet hours from their stored row (the default when none). */
export function reminderPreferenceOf(
    row: { timeZone: string; quietHoursStartMinute: number | null; quietHoursEndMinute: number | null } | null | undefined,
): ReminderPreference {
    if (!row) return { timeZone: DEFAULT_REMINDER_TIME_ZONE, quietHours: null };
    return {
        timeZone: canonicalTimeZone(row.timeZone) ?? DEFAULT_REMINDER_TIME_ZONE,
        quietHours: quietHoursOf(row.quietHoursStartMinute, row.quietHoursEndMinute),
    };
}

/** These people's reminder preferences in this workspace, the default for anyone who chose none. */
export async function readReminderPreferences(
    db: PrismaTx,
    tenantId: string,
    userIds: readonly string[],
): Promise<Map<string, ReminderPreference>> {
    const ids = [...new Set(userIds)];
    const out = new Map<string, ReminderPreference>(ids.map((id) => [id, reminderPreferenceOf(null)]));
    if (ids.length === 0) return out;
    const rows = await db.userNotificationPreference.findMany({
        where: { tenantId, userId: { in: ids } },
        select: { userId: true, timeZone: true, quietHoursStartMinute: true, quietHoursEndMinute: true },
        take: ids.length,
    });
    for (const row of rows) out.set(row.userId, reminderPreferenceOf(row));
    return out;
}

/**
 * The zone this person reads their day in: their reminder preference, or
 * Europe/Sofia for a person who chose none (and for a context naming nobody).
 */
export async function ownReminderTimeZone(db: PrismaTx, ctx: RequestContext): Promise<string> {
    if (!ctx.userId) return DEFAULT_REMINDER_TIME_ZONE;
    const prefs = await readReminderPreferences(db, ctx.tenantId, [ctx.userId]);
    return (prefs.get(ctx.userId) ?? reminderPreferenceOf(null)).timeZone;
}

/**
 * Bring these module tasks' reminders in line with the tasks as they now are,
 * in the caller's transaction (the module's own, or a pass acting as a
 * person). Takes a share lock on the tasks first, so a concurrent change of
 * one of them commits before or after this, never in between.
 */
export async function syncModuleTaskRemindersInTx(
    db: PrismaTx,
    ctx: RequestContext,
    moduleId: GrantedModuleId,
    taskIds: readonly string[],
    now: Date = new Date(),
): Promise<{ pending: number; cancelled: number }> {
    const ids = [...new Set(taskIds)];
    const result = { pending: 0, cancelled: 0 };
    if (ids.length === 0) return result;
    await bindModuleTaskWriter(db, ctx, moduleId);
    await db.$queryRaw`SELECT "id" FROM "Task" WHERE "tenantId" = ${ctx.tenantId} AND "id" = ANY(${ids}::text[]) FOR SHARE`;
    const tasks: ReminderTaskRow[] = await db.task.findMany({
        where: { id: { in: ids }, tenantId: ctx.tenantId, sourceModule: moduleId as GrantedModule },
        select: REMINDER_TASK_SELECT,
        take: ids.length,
    });
    if (tasks.length === 0) return result;
    const preferences = await readReminderPreferences(
        db,
        ctx.tenantId,
        tasks.flatMap((t) => (t.assigneeUserId ? [t.assigneeUserId] : [])),
    );
    const preferenceOf = (userId: string) => preferences.get(userId) ?? reminderPreferenceOf(null);
    // Every row that can still change: a waiting one of any due version, and
    // whatever the current due version holds.
    const rows = await db.taskReminder.findMany({
        where: {
            tenantId: ctx.tenantId,
            channel: TASK_REMINDER_CHANNEL,
            taskId: { in: tasks.map((t) => t.id) },
            OR: [{ status: 'PENDING' }, ...tasks.map((t) => ({ taskId: t.id, dueVersion: t.dueVersion }))],
        },
        select: { id: true, taskId: true, dueVersion: true, status: true, recipientUserId: true, fireAt: true },
        take: tasks.length * 4,
    });
    const settle = (outcome: TaskReminderOutcome) => ({ status: 'CANCELLED' as const, outcome, settledAt: now });

    for (const task of tasks) {
        const ofTask = rows.filter((r) => r.taskId === task.id);
        for (const stale of ofTask.filter((r) => r.dueVersion !== task.dueVersion && r.status === 'PENDING')) {
            await db.taskReminder.updateMany({ where: { id: stale.id, status: 'PENDING' }, data: settle('DUE_MOVED') });
            result.cancelled++;
        }
        const current = ofTask.find((r) => r.dueVersion === task.dueVersion);
        const target = reminderTargetOf(task, preferenceOf, now);
        if (current?.status === 'SENT') continue;
        if (target.kind === 'NONE') {
            if (current?.status === 'PENDING') {
                await db.taskReminder.updateMany({ where: { id: current.id, status: 'PENDING' }, data: settle(target.outcome) });
                result.cancelled++;
            }
            continue;
        }
        result.pending++;
        if (!current) {
            await db.taskReminder.createMany({
                data: [
                    {
                        tenantId: ctx.tenantId,
                        taskId: task.id,
                        dueVersion: task.dueVersion,
                        channel: TASK_REMINDER_CHANNEL,
                        sourceModule: moduleId as GrantedModule,
                        recipientUserId: target.recipientUserId,
                        fireAt: target.fireAt,
                    },
                ],
                skipDuplicates: true,
            });
            continue;
        }
        const unchanged =
            current.status === 'PENDING' &&
            current.recipientUserId === target.recipientUserId &&
            current.fireAt.getTime() === target.fireAt.getTime();
        if (unchanged) continue;
        // A cancelled or skipped row of this due version comes back when the
        // task asks for it again (reopened, assigned): still one per version.
        await db.taskReminder.updateMany({
            where: { id: current.id, status: { not: 'SENT' } },
            data: {
                status: 'PENDING',
                recipientUserId: target.recipientUserId,
                fireAt: target.fireAt,
                outcome: null,
                settledAt: null,
            },
        });
    }
    return result;
}

// ─── The person's own preferences ──────────────────────────────────────────

export interface TaskReminderPreferencesView {
    /** Whether anything here follows the setting: module tasks, or an audit firm's My day. */
    available: boolean;
    /** Whether task reminders reach the person here. False where only My day follows the zone. */
    remindersApply: boolean;
    timeZone: string;
    defaultTimeZone: string;
    quietHours: QuietHours | null;
}

export interface TaskReminderPreferencesInput {
    timeZone: string;
    quietHours: QuietHours | null;
}

/** The caller's zone and quiet hours in this workspace. */
export async function getTaskReminderPreferences(ctx: RequestContext): Promise<TaskReminderPreferencesView> {
    assertCanRead(ctx);
    // Only a module whose records are tasks has these reminders: Islestone's go by its own settings.
    const remindersApply = modulesReadableBy(ctx.heldModules, ctx.appPermissions).some((m) => MODULE_ROW_READ_KEYS[m].length > 0);
    // An audit firm holds no module, yet its My day counts "today" in this zone.
    // Loaded here: every task writer imports this file, and none of them needs it.
    const isAuditFirm = async () => {
        const { readTenantEdition } = await import('@/lib/edition/tenant-edition');
        return (await readTenantEdition({ tenantId: ctx.tenantId })) === 'AUDIT';
    };
    const available = remindersApply || (await isAuditFirm());
    const preference = ctx.userId
        ? await runInTenantContext(ctx, async (db) => (await readReminderPreferences(db, ctx.tenantId, [ctx.userId as string])).get(ctx.userId as string))
        : undefined;
    const p = preference ?? reminderPreferenceOf(null);
    return { available, remindersApply, timeZone: p.timeZone, defaultTimeZone: DEFAULT_REMINDER_TIME_ZONE, quietHours: p.quietHours };
}

/**
 * Set the caller's own zone and quiet hours, and re-plan their waiting
 * reminders. A person only: an API key has no reminders to receive.
 */
export async function setTaskReminderPreferences(
    ctx: RequestContext,
    input: TaskReminderPreferencesInput,
    now: Date = new Date(),
): Promise<TaskReminderPreferencesView> {
    assertCanRead(ctx);
    if (ctx.apiKeyId || !ctx.userId) {
        throw forbidden('Reminder preferences are set by the person they are for.', {
            reason: 'TASK_REMINDER_PREFERENCES_PERSON_ONLY',
        });
    }
    const timeZone = canonicalTimeZone(input.timeZone);
    if (!timeZone) throw badRequest('That is not a time zone.', { reason: 'INVALID_TIME_ZONE' });
    let quiet: QuietHours | null = null;
    if (input.quietHours) {
        const { startMinute, endMinute } = input.quietHours;
        if (!isMinuteOfDay(startMinute) || !isMinuteOfDay(endMinute) || startMinute === endMinute) {
            throw badRequest('Quiet hours need a start and an end that differ.', { reason: 'INVALID_QUIET_HOURS' });
        }
        quiet = { startMinute, endMinute };
    }
    const userId = ctx.userId;
    const readable = modulesReadableBy(ctx.heldModules, ctx.appPermissions);
    await runInTenantContext(ctx, async (db) => {
        const data = {
            timeZone,
            quietHoursStartMinute: quiet?.startMinute ?? null,
            quietHoursEndMinute: quiet?.endMinute ?? null,
        };
        const row = await db.userNotificationPreference.upsert({
            where: { userId_tenantId: { userId, tenantId: ctx.tenantId } },
            create: { userId, tenantId: ctx.tenantId, ...data },
            update: data,
            select: { id: true },
        });
        await logEvent(db, ctx, {
            action: 'TASK_REMINDER_PREFERENCES_CHANGED',
            entityType: 'UserNotificationPreference',
            entityId: row.id,
            details: 'Task reminder preferences changed',
            detailsJson: {
                category: 'custom',
                event: 'task_reminder_preferences_changed',
                after: { timeZone, quietHoursStartMinute: data.quietHoursStartMinute, quietHoursEndMinute: data.quietHoursEndMinute },
            },
        });
        if (readable.length === 0) return;
        const waiting = await db.taskReminder.findMany({
            where: {
                tenantId: ctx.tenantId,
                recipientUserId: userId,
                status: 'PENDING',
                sourceModule: { in: readable as GrantedModule[] },
            },
            select: { taskId: true, sourceModule: true },
            orderBy: { fireAt: 'asc' },
            take: REPLAN_LIMIT,
        });
        for (const moduleId of readable) {
            const taskIds = waiting.filter((w) => w.sourceModule === moduleId).map((w) => w.taskId);
            if (taskIds.length > 0) await syncModuleTaskRemindersInTx(db, ctx, moduleId, taskIds, now);
        }
    });
    return getTaskReminderPreferences(ctx);
}

/** Waiting reminders a preference change re-plans at once; the daily rebuild reaches the rest. */
const REPLAN_LIMIT = 500;
