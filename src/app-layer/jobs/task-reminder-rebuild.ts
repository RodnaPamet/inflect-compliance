/**
 * Re-derive waiting module task reminders from the current task versions
 * (Inflect Business P05.3, U23). Daily, and on demand for one workspace.
 *
 * The task commands keep each reminder row true of its task in the same
 * transaction; this catches what no task command sees: a person removed
 * from the workspace, a module key withdrawn, a reminder planned under a
 * build that has since been fixed. It is also the rollback's repair: with
 * dispatch paused, rows keep being written; once dispatch is back, this
 * re-plans every waiting one from the tasks as they now are (and the
 * dispatcher declines any whose deadline passed meanwhile).
 *
 * Each workspace's tasks are synced as each assignee, never as the
 * workspace (`rebuildTaskRemindersForTenant`). One workspace's failure
 * leaves the others rebuilt.
 */
import type { GrantedModule } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { runWithAuditContext } from '@/lib/audit-context';
import { runInTenantContext } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import { runJob } from '@/lib/observability/job-runner';
import { GRANTED_MODULES, modulesReadableBy, type GrantedModuleId } from '@/lib/modules/gate';
import { readHeldModulesByTenantIds } from '@/lib/server/module-grants.server';
import { TERMINAL_TASK_STATUSES } from '../domain/task-status';
import { resolveMemberContext } from '../context-system';
import { syncModuleTaskRemindersInTx } from '../usecases/task-reminders';

/** Workspaces one scheduled pass reads; more are reached the next day. */
const WORKSPACE_CAP = 2_000;

export interface TaskReminderRebuildOptions {
    tenantId?: string;
    now?: Date;
}

export interface TaskReminderRebuildRun {
    workspaces: number;
    failedWorkspaces: number;
    people: number;
    pending: number;
    cancelled: number;
    truncated: boolean;
}

/** The workspaces that hold a module now: only they can have reminders to rebuild. */
async function workspacesHoldingAModule(): Promise<string[]> {
    const tenants = await prisma.tenant.findMany({
        where: { deletedAt: null },
        select: { id: true },
        orderBy: { id: 'asc' },
        take: WORKSPACE_CAP,
    });
    const held = await readHeldModulesByTenantIds(tenants.map((t) => t.id));
    return tenants.map((t) => t.id).filter((id) => (held.get(id) ?? []).some((m) => GRANTED_MODULES.includes(m)));
}

/** Tasks and reminders one workspace's rebuild reads; more is reported, and reached the next day. */
export const REBUILD_READ_CAP = 5_000;

const DAY_MS = 24 * 60 * 60_000;

export interface TaskReminderRebuildResult {
    people: number;
    pending: number;
    cancelled: number;
    /** A read reached `REBUILD_READ_CAP`. */
    truncated: boolean;
}

/**
 * Re-derive one workspace's waiting reminders from its module tasks as they
 * now are. Each person's tasks are synced as that person (their membership,
 * their modules, their private tasks), never as the workspace; a person who
 * left, or no longer reads the module, has their waiting reminders declined.
 */
export async function rebuildTaskRemindersForTenant(
    tenantId: string,
    now: Date = new Date(),
): Promise<TaskReminderRebuildResult> {
    const result: TaskReminderRebuildResult = { people: 0, pending: 0, cancelled: 0, truncated: false };
    const held = (await readHeldModulesByTenantIds([tenantId])).get(tenantId) ?? [];
    const modules = held.filter((m) => GRANTED_MODULES.includes(m)) as GrantedModule[];
    if (modules.length === 0) return result;
    // A date-only deadline is a `date` (midnight UTC of its day); a day before
    // today in UTC still covers every zone's today, and the sync declines
    // what has passed.
    const sinceDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - DAY_MS);
    const [open, waiting] = await Promise.all([
        prisma.task.findMany({
            where: {
                tenantId,
                sourceModule: { in: modules },
                deletedAt: null,
                status: { notIn: [...TERMINAL_TASK_STATUSES] },
                assigneeUserId: { not: null },
                OR: [{ dueAt: { gt: now } }, { dueOn: { gte: sinceDay } }],
            },
            select: { id: true, assigneeUserId: true, sourceModule: true },
            orderBy: { id: 'asc' },
            take: REBUILD_READ_CAP,
        }),
        prisma.taskReminder.findMany({
            where: { tenantId, status: 'PENDING', sourceModule: { in: modules } },
            select: { taskId: true, recipientUserId: true, sourceModule: true },
            orderBy: { fireAt: 'asc' },
            take: REBUILD_READ_CAP,
        }),
    ]);
    result.truncated = open.length >= REBUILD_READ_CAP || waiting.length >= REBUILD_READ_CAP;

    const byPerson = new Map<string, Map<GrantedModuleId, Set<string>>>();
    const add = (userId: string, moduleId: GrantedModuleId, taskId: string) => {
        const ofPerson = byPerson.get(userId) ?? new Map<GrantedModuleId, Set<string>>();
        const set = ofPerson.get(moduleId) ?? new Set<string>();
        set.add(taskId);
        ofPerson.set(moduleId, set);
        byPerson.set(userId, ofPerson);
    };
    for (const t of open) if (t.assigneeUserId && t.sourceModule) add(t.assigneeUserId, t.sourceModule as GrantedModuleId, t.id);
    for (const r of waiting) add(r.recipientUserId, r.sourceModule as GrantedModuleId, r.taskId);

    for (const [userId, ofPerson] of byPerson) {
        result.people++;
        const ctx = await resolveMemberContext({ tenantId, userId, job: 'task-reminder-rebuild' });
        const readable = ctx ? modulesReadableBy(ctx.heldModules, ctx.appPermissions) : [];
        for (const [moduleId, taskIds] of ofPerson) {
            if (!ctx || !readable.includes(moduleId)) {
                // No context of theirs can reach these rows: declined by the
                // owning client, attributed to this job in the audit trail.
                const declined = await runWithAuditContext(
                    { tenantId, requestId: 'job:task-reminder-rebuild', source: 'task-reminder-rebuild' },
                    () =>
                        prisma.taskReminder.updateMany({
                            where: { tenantId, recipientUserId: userId, sourceModule: moduleId as GrantedModule, status: 'PENDING' },
                            data: { status: 'SKIPPED', outcome: ctx ? 'RECIPIENT_CANNOT_READ' : 'RECIPIENT_NOT_MEMBER', settledAt: now },
                        }),
                );
                result.cancelled += declined.count;
                continue;
            }
            try {
                const synced = await runInTenantContext(ctx, (db) => syncModuleTaskRemindersInTx(db, ctx, moduleId, [...taskIds], now));
                result.pending += synced.pending;
                result.cancelled += synced.cancelled;
            } catch (err) {
                // One person's failure leaves the others' reminders rebuilt.
                logger.warn('task reminders: rebuild failed for one person', {
                    component: 'job',
                    tenantId,
                    error: err instanceof Error ? err.message : String(err),
                });
            }
        }
    }
    return result;
}

export async function rebuildTaskReminders(options: TaskReminderRebuildOptions = {}): Promise<TaskReminderRebuildRun> {
    const now = options.now ?? new Date();
    const tenantIds = options.tenantId ? [options.tenantId] : await workspacesHoldingAModule();
    const run: TaskReminderRebuildRun = { workspaces: 0, failedWorkspaces: 0, people: 0, pending: 0, cancelled: 0, truncated: false };
    for (const tenantId of tenantIds) {
        run.workspaces++;
        try {
            const r = await rebuildTaskRemindersForTenant(tenantId, now);
            run.people += r.people;
            run.pending += r.pending;
            run.cancelled += r.cancelled;
            run.truncated ||= r.truncated;
        } catch (err) {
            run.failedWorkspaces++;
            logger.warn('task reminders: rebuild failed for one workspace', {
                component: 'job',
                tenantId,
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
    return run;
}

export async function runTaskReminderRebuild(options: TaskReminderRebuildOptions = {}): Promise<TaskReminderRebuildRun> {
    return runJob('task-reminder-rebuild', async () => {
        const run = await rebuildTaskReminders(options);
        logger.info('task reminders rebuilt', { component: 'job', ...run });
        return run;
    });
}
