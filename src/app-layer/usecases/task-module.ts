/**
 * A module's tasks on the one task engine (Inflect Business P05.1b,
 * decision U23).
 *
 * A module keeps no task model of its own: its follow-ups are `Task` rows
 * with `sourceModule` set, attached to its records through `TaskLink`. These
 * are the Platform primitives a module's own usecases call, inside their own
 * transaction, so the task change, the module's timeline fact, its audit row
 * and its outbox row commit together.
 *
 * Every primitive first names the module as the transaction's task writer
 * (`app.task_writer_module`). The RESTRICTIVE policies `module_task_writer_*`
 * refuse any other write of a module task and its children, so the generic
 * task paths (which also refuse by name, `MODULE_TASK_OWN_ROUTES`) cannot
 * complete, reassign or cancel a module's task behind the module's back.
 *
 * What a module's caller may do is the module's policy to decide BEFORE it
 * calls in here; these primitives check only that the workspace holds the
 * module and that the caller is a person, and keep the engine's invariants:
 * the key sequence, the deadline columns, the version the caller read.
 */
import { createHash } from 'node:crypto';
import type { GrantedModule, Prisma, TaskLinkEntityType, TaskStatus } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { TaskRepository } from '@/app-layer/repositories/TaskRepository';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError, internal, notFound } from '@/lib/errors/types';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { storedDeadline, type TaskDeadline } from '@/lib/tasks/deadline';
import { bumpEntityCacheVersion } from '@/lib/cache/list-cache';
import type { TaskAudience } from '@/lib/modules/task-audiences';
import { bindModuleTaskWriter, withModuleTaskAudienceInTx } from './task-module-writer';
import { syncModuleTaskRemindersInTx } from './task-reminders';

export { bindModuleTaskWriter, withModuleTaskAudienceInTx };

/**
 * A module's task is changed only through its module: CRM records a
 * completion, a reassignment or a cancellation on the account's timeline in
 * the same transaction, which a generic write would skip. So every generic
 * write path (`task.ts`, `task-checklist.ts`) refuses a task with a
 * `sourceModule`, the whole batch for a bulk action, before writing anything.
 * The row policies `module_task_writer_*` refuse the same write in the
 * database for any path that forgets to ask.
 */
export function refuseModuleTaskWrite(tasks: ReadonlyArray<{ sourceModule?: GrantedModuleId | GrantedModule | null }>): void {
    if (tasks.some((t) => t.sourceModule)) {
        throw new ConflictError('This task belongs to a module. Change it from that module.', {
            reason: 'MODULE_TASK_OWN_ROUTES',
        });
    }
}

/** A record a module task is about. */
export interface ModuleTaskLink {
    entityType: TaskLinkEntityType;
    entityId: string;
}

/** The columns a module reads back. */
export const MODULE_TASK_SELECT = {
    id: true,
    key: true,
    title: true,
    description: true,
    status: true,
    version: true,
    dueVersion: true,
    dueAt: true,
    dueOn: true,
    dueTimeZone: true,
    assigneeUserId: true,
    createdByUserId: true,
    visibleToUserId: true,
    visibleToAudience: true,
    completedAt: true,
    sourceModule: true,
    createKey: true,
    createdAt: true,
    updatedAt: true,
    links: { select: { entityType: true, entityId: true } },
} as const satisfies Prisma.TaskSelect;

export type ModuleTaskRow = Prisma.TaskGetPayload<{ select: typeof MODULE_TASK_SELECT }>;

export interface CreateModuleTaskInput {
    title: string;
    description?: string | null;
    assigneeUserId?: string | null;
    deadline?: TaskDeadline | null;
    /** The one person who reads it, for a task on a record private to them. */
    visibleToUserId?: string | null;
    /** The one group that reads it, for a task on a record only that group opens. */
    visibleToAudience?: TaskAudience | null;
    links: readonly ModuleTaskLink[];
    /** The caller's idempotency key, and the fingerprint of what it asked. */
    createKey?: string | null;
    createFingerprint?: string | null;
    /** For the audit row: a short code naming why the module opened it. */
    auditEvent: string;
}

/**
 * Open a module task. With a create key, a repeated key by the same person
 * with the same fingerprint returns the first task (`replayed`), anything
 * else under the key is a 409 the module names (`keyReusedReason`).
 */
export async function createModuleTaskInTx(
    db: PrismaTx,
    ctx: RequestContext,
    moduleId: GrantedModuleId,
    input: CreateModuleTaskInput,
    keyReusedReason = 'MODULE_TASK_KEY_REUSED',
): Promise<{ task: ModuleTaskRow; replayed: boolean }> {
    await bindModuleTaskWriter(db, ctx, moduleId);
    if (input.links.length === 0) throw internal('A module task is about at least one record.');
    const due = storedDeadline(input.deadline ?? null);
    const key = await TaskRepository.mintKey(db, ctx);
    const row: Prisma.TaskCreateManyInput = {
        tenantId: ctx.tenantId,
        key,
        title: input.title,
        description: input.description ?? null,
        type: 'TASK',
        severity: 'MEDIUM',
        priority: 'P2',
        source: 'MANUAL',
        status: 'OPEN',
        dueAt: due.dueAt,
        dueOn: due.dueOn,
        dueTimeZone: due.dueTimeZone,
        assigneeUserId: input.assigneeUserId ?? null,
        createdByUserId: ctx.userId as string,
        sourceModule: moduleId as GrantedModule,
        visibleToUserId: input.visibleToUserId ?? null,
        visibleToAudience: input.visibleToAudience ?? null,
        createKey: input.createKey ?? null,
        createFingerprint: input.createKey ? (input.createFingerprint ?? null) : null,
    };
    let taskId: string;
    if (input.createKey) {
        // ON CONFLICT DO NOTHING: a concurrent first use of the same key waits
        // for the winner, inserts nothing and reads the winner's task. The
        // minted key is then a gap in the sequence, which nothing relies on.
        const inserted = await db.task.createMany({ data: [row], skipDuplicates: true });
        const found = await db.task.findFirst({
            where: { tenantId: ctx.tenantId, createKey: input.createKey, sourceModule: moduleId as GrantedModule },
            select: { id: true, createdByUserId: true, createFingerprint: true },
        });
        if (!found) {
            // The key is taken by a task this caller cannot see: another
            // person's, or another module's. Never name it.
            throw new ConflictError('That key was already used for another task.', { reason: keyReusedReason });
        }
        if (inserted.count === 0) {
            if (found.createdByUserId !== ctx.userId || found.createFingerprint !== (input.createFingerprint ?? null)) {
                throw new ConflictError('That key was already used for another task.', { reason: keyReusedReason });
            }
            return { task: await readModuleTaskInTx(db, ctx, moduleId, found.id), replayed: true };
        }
        taskId = found.id;
    } else {
        taskId = (await db.task.create({ data: row as Prisma.TaskUncheckedCreateInput, select: { id: true } })).id;
    }
    await db.taskLink.createMany({
        data: input.links.map((l) => ({
            tenantId: ctx.tenantId,
            taskId,
            entityType: l.entityType,
            entityId: l.entityId,
            relation: 'RELATES_TO' as const,
        })),
    });
    await logEvent(db, ctx, {
        action: 'TASK_CREATED',
        entityType: 'Task',
        entityId: taskId,
        details: `Created task ${key}`,
        detailsJson: {
            category: 'entity_lifecycle',
            entityName: 'Task',
            operation: 'created',
            summary: 'TASK_CREATED',
            sourceModule: moduleId,
            event: input.auditEvent,
            ...(input.assigneeUserId ? { targetUserId: input.assigneeUserId } : {}),
        },
    });
    await syncModuleTaskRemindersInTx(db, ctx, moduleId, [taskId]);
    return { task: await readModuleTaskInTx(db, ctx, moduleId, taskId), replayed: false };
}

/**
 * Call AFTER a module's transaction that wrote a task commits. The legacy
 * task list, its counts and the MCP `list_tasks` read are cached by version
 * (`cachedListRead` / `cachedAggregationRead`, entity `task`), and every
 * module task is in them (U23): without this, a task a module created,
 * completed or moved showed there only once the cache's TTL ran out. The
 * P05.H review found a completed CRM task still overdue on the legacy list.
 * Never inside the transaction (a read between the bump and the commit would
 * cache the old rows under the new version); it never throws.
 */
export async function moduleTasksChanged(ctx: RequestContext): Promise<void> {
    await bumpEntityCacheVersion(ctx, 'task');
}

/** A module task the caller may see, or a 404. */
export async function readModuleTaskInTx(
    db: PrismaTx,
    ctx: RequestContext,
    moduleId: GrantedModuleId,
    taskId: string,
): Promise<ModuleTaskRow> {
    const task = await db.task.findFirst({
        where: { id: taskId, tenantId: ctx.tenantId, sourceModule: moduleId as GrantedModule, deletedAt: null },
        select: MODULE_TASK_SELECT,
    });
    if (!task) throw notFound('Task not found', { reason: 'MODULE_TASK_NOT_FOUND' });
    return task;
}

export interface ModuleTaskChange {
    title?: string;
    description?: string | null;
    status?: TaskStatus;
    completedAt?: Date | null;
    assigneeUserId?: string | null;
    deadline?: TaskDeadline | null;
    visibleToUserId?: string | null;
}

/**
 * Change a module task only if it still has the version the caller read.
 * The trigger raises the version (and the due version when the deadline
 * moved); the caller gets the row as it now is, or `null` when another change
 * came first, so it can answer with the latest it may see.
 */
export async function changeModuleTaskInTx(
    db: PrismaTx,
    ctx: RequestContext,
    moduleId: GrantedModuleId,
    taskId: string,
    expectedVersion: number,
    change: ModuleTaskChange,
): Promise<ModuleTaskRow | null> {
    await bindModuleTaskWriter(db, ctx, moduleId);
    const data: Prisma.TaskUncheckedUpdateManyInput = {};
    if (change.title !== undefined) data.title = change.title;
    if (change.description !== undefined) data.description = change.description;
    if (change.status !== undefined) data.status = change.status;
    if (change.completedAt !== undefined) data.completedAt = change.completedAt;
    if (change.assigneeUserId !== undefined) data.assigneeUserId = change.assigneeUserId;
    if (change.visibleToUserId !== undefined) data.visibleToUserId = change.visibleToUserId;
    if (change.deadline !== undefined) Object.assign(data, storedDeadline(change.deadline));
    const moved = await db.task.updateMany({
        where: { id: taskId, tenantId: ctx.tenantId, sourceModule: moduleId as GrantedModule, version: expectedVersion, deletedAt: null },
        data,
    });
    if (moved.count === 0) return null;
    // The reminder of its due version follows the task in the same
    // transaction: closed, moved or reassigned, the old one never fires.
    await syncModuleTaskRemindersInTx(db, ctx, moduleId, [taskId]);
    return readModuleTaskInTx(db, ctx, moduleId, taskId);
}

/**
 * Point every task about a record at one reader, or at none (the whole team
 * that may read the module): a module calls this when the record's own
 * visibility changes, in the same transaction. Answers how many moved.
 */
export async function setModuleTaskReaderInTx(
    db: PrismaTx,
    ctx: RequestContext,
    moduleId: GrantedModuleId,
    about: ModuleTaskLink,
    visibleToUserId: string | null,
): Promise<number> {
    await bindModuleTaskWriter(db, ctx, moduleId);
    const changing = await db.task.findMany({
        where: {
            tenantId: ctx.tenantId,
            sourceModule: moduleId as GrantedModule,
            links: { some: { entityType: about.entityType, entityId: about.entityId } },
            // Only the tasks that change: `NOT (x = y)` would skip a NULL.
            ...(visibleToUserId === null
                ? { visibleToUserId: { not: null } }
                : { OR: [{ visibleToUserId: null }, { visibleToUserId: { not: visibleToUserId } }] }),
        },
        select: { id: true },
    }); // guardrail-allow: unbounded — every task about the record changes reader, or one is left readable by the wrong person
    if (changing.length === 0) return 0;
    const ids = changing.map((t) => t.id);
    const moved = await db.task.updateMany({ where: { id: { in: ids }, tenantId: ctx.tenantId }, data: { visibleToUserId } });
    // A reminder never reaches somebody who can no longer see its task.
    await syncModuleTaskRemindersInTx(db, ctx, moduleId, ids);
    return moved.count;
}

/**
 * Point every task about a record at a narrower audience, in the module's
 * transaction: a module calls this when the record itself becomes readable by
 * fewer people. The caller need not belong to the audience (restricting an
 * employment does not take the key that reads it afterwards). Answers how
 * many moved.
 */
export async function setModuleTaskAudienceInTx(
    db: PrismaTx,
    ctx: RequestContext,
    moduleId: GrantedModuleId,
    about: ModuleTaskLink,
    audience: TaskAudience,
): Promise<number> {
    await bindModuleTaskWriter(db, ctx, moduleId);
    return withModuleTaskAudienceInTx(db, ctx, [audience], async () => {
        const changing = await db.task.findMany({ where: otherAudienceWhere(ctx.tenantId, moduleId, [about], audience), select: { id: true } }); // guardrail-allow: unbounded — every task about the record moves, or one stays readable by the wrong people
        if (changing.length === 0) return 0;
        const ids = changing.map((t) => t.id);
        const moved = await db.task.updateMany({ where: { id: { in: ids }, tenantId: ctx.tenantId }, data: { visibleToAudience: audience } });
        await syncModuleTaskRemindersInTx(db, ctx, moduleId, ids);
        return moved.count;
    });
}

/** A module's tasks about these records that name another audience, or none (`NOT (x = y)` would skip a NULL). */
function otherAudienceWhere(
    tenantId: string,
    moduleId: GrantedModuleId,
    about: readonly ModuleTaskLink[],
    audience: TaskAudience,
) {
    return {
        tenantId,
        sourceModule: moduleId as GrantedModule,
        links: { some: { OR: about.map((a) => ({ entityType: a.entityType, entityId: a.entityId })) } },
        OR: [{ visibleToAudience: null }, { visibleToAudience: { not: audience } }],
    } satisfies Prisma.TaskWhereInput;
}

/** The part of the owning client `restrictModuleTasksAsOwner` uses, so a fake can serve it. */
export interface OwnerTaskDb {
    task: {
        updateMany(args: { where: Prisma.TaskWhereInput; data: { visibleToAudience: TaskAudience } }): Promise<{ count: number }>;
    };
}

/**
 * The same, for a pass that runs as the owning role over one workspace and
 * names no person: a data subject's erasure restricting the records it must
 * keep. A waiting reminder is left as it is; the reminder pass reads each task
 * as its recipient and tells nobody who may no longer see it.
 */
export async function restrictModuleTasksAsOwner(
    db: OwnerTaskDb,
    tenantId: string,
    moduleId: GrantedModuleId,
    about: readonly ModuleTaskLink[],
    audience: TaskAudience,
): Promise<number> {
    if (about.length === 0) return 0;
    const moved = await db.task.updateMany({
        where: otherAudienceWhere(tenantId, moduleId, about, audience),
        data: { visibleToAudience: audience },
    });
    return moved.count;
}

/**
 * Give every open task about a record to one person, in the module's
 * transaction (a record that becomes private to its owner hands them its open
 * tasks, so nobody is left assigned a task they can no longer read). Answers
 * each task moved, with its new version and who held it, so the module can
 * record one fact per task.
 */
export async function reassignOpenModuleTasksInTx(
    db: PrismaTx,
    ctx: RequestContext,
    moduleId: GrantedModuleId,
    about: ModuleTaskLink,
    toUserId: string,
    openStatuses: readonly TaskStatus[],
): Promise<Array<{ id: string; version: number; fromAssigneeUserId: string | null }>> {
    await bindModuleTaskWriter(db, ctx, moduleId);
    const where: Prisma.TaskWhereInput = {
        tenantId: ctx.tenantId,
        sourceModule: moduleId as GrantedModule,
        deletedAt: null,
        status: { in: [...openStatuses] },
        links: { some: { entityType: about.entityType, entityId: about.entityId } },
        OR: [{ assigneeUserId: null }, { assigneeUserId: { not: toUserId } }],
    };
    // Every open task about the record moves, or one is left with a person who cannot read it.
    const before = await db.task.findMany({ where, select: { id: true, assigneeUserId: true } }); // guardrail-allow: unbounded
    if (before.length === 0) return [];
    const ids = before.map((t) => t.id);
    await db.task.updateMany({ where: { id: { in: ids }, tenantId: ctx.tenantId }, data: { assigneeUserId: toUserId } });
    const after = await db.task.findMany({
        where: { id: { in: ids }, tenantId: ctx.tenantId },
        select: { id: true, version: true },
        take: ids.length,
    });
    await syncModuleTaskRemindersInTx(db, ctx, moduleId, ids);
    const from = new Map(before.map((t) => [t.id, t.assigneeUserId]));
    return after.map((t) => ({ id: t.id, version: t.version, fromAssigneeUserId: from.get(t.id) ?? null }));
}

export interface ModuleTaskQuery {
    about?: ModuleTaskLink;
    /** A person's tasks, or (`null`) nobody's yet. */
    assigneeUserId?: string | null;
    statuses?: readonly TaskStatus[];
    /** Only tasks whose deadline has passed at this instant. */
    overdueAt?: Date;
    /** Only tasks due at or before this instant. */
    dueBefore?: Date;
    /**
     * Also the tasks in these statuses completed at or after this instant,
     * whatever their deadline (a day's list: what is due, and what was done).
     */
    alsoCompleted?: { statuses: readonly TaskStatus[]; since: Date };
    /** Only the tasks opened under these create keys: which of them exist already. */
    createKeys?: readonly string[];
}

/**
 * The one where clause a module's task list and its counts share (P11.1: a
 * report's overdue figure counts exactly the tasks its drill-down lists). The
 * row policies still decide which of them the caller may read.
 */
export function moduleTaskWhere(ctx: RequestContext, moduleId: GrantedModuleId, query: ModuleTaskQuery): Prisma.TaskWhereInput {
    const dueAt: Prisma.DateTimeNullableFilter = {};
    if (query.overdueAt) dueAt.lt = query.overdueAt;
    if (query.dueBefore) dueAt.lte = query.dueBefore;
    const due: Prisma.TaskWhereInput = {
        ...(query.statuses ? { status: { in: [...query.statuses] } } : {}),
        ...(query.overdueAt || query.dueBefore ? { dueAt } : {}),
    };
    const completed: Prisma.TaskWhereInput | null = query.alsoCompleted
        ? { status: { in: [...query.alsoCompleted.statuses] }, completedAt: { gte: query.alsoCompleted.since } }
        : null;
    return {
        tenantId: ctx.tenantId,
        sourceModule: moduleId as GrantedModule,
        deletedAt: null,
        ...(query.about ? { links: { some: { entityType: query.about.entityType, entityId: query.about.entityId } } } : {}),
        ...(query.assigneeUserId !== undefined ? { assigneeUserId: query.assigneeUserId } : {}),
        ...(query.createKeys ? { createKey: { in: [...query.createKeys] } } : {}),
        ...(completed ? { OR: [due, completed] } : due),
    };
}

/** Module tasks the caller may see, soonest deadline first, then oldest. */
export async function listModuleTasksInTx(
    db: PrismaTx,
    ctx: RequestContext,
    moduleId: GrantedModuleId,
    query: ModuleTaskQuery,
    page: { take: number; cursor?: string | null },
): Promise<ModuleTaskRow[]> {
    return db.task.findMany({
        where: moduleTaskWhere(ctx, moduleId, query),
        orderBy: [{ dueAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }, { id: 'asc' }],
        take: page.take,
        ...(page.cursor ? { cursor: { id: page.cursor }, skip: 1 } : {}),
        select: MODULE_TASK_SELECT,
    });
}

/** How many of a module's tasks the query finds, and the latest change among them, counted by the database. */
export async function countModuleTasksInTx(
    db: PrismaTx,
    ctx: RequestContext,
    moduleId: GrantedModuleId,
    query: ModuleTaskQuery,
): Promise<{ count: number; latestUpdatedAt: Date | null }> {
    const found = await db.task.aggregate({
        where: moduleTaskWhere(ctx, moduleId, query),
        _count: { _all: true },
        _max: { updatedAt: true },
    });
    return { count: found._count._all, latestUpdatedAt: found._max.updatedAt ?? null };
}

/** The fingerprint of a create command's input, for `createFingerprint`. */
export function moduleTaskFingerprint(parts: readonly (string | number | null | undefined)[]): string {
    return createHash('sha256').update(JSON.stringify(parts.map((p) => (p === undefined ? null : p)))).digest('hex');
}
