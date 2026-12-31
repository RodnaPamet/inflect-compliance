/**
 * A change of dates from the PM module's timeline, with the items it pushes
 * later (Islestone module A15; Islestone's `rescheduleWorkItems` in
 * `usecases/work-item.ts`, same licensor; its ADR 0010 §6 and owner decision
 * 194). A single item's change without the push is `updateWorkItem`, the same
 * versioned write its page makes.
 *
 * The dragged item's new dates and those of the items downstream of it, all
 * or nothing, in one transaction:
 *
 *   1. the workspace's graph lock FIRST (the relations the downstream check
 *      reads cannot change under it), then every item's row in id order
 *      (decision 173), then the rows read;
 *   2. each item's version equals the one sent, or 409 `VERSION_CONFLICT`
 *      naming the stale items, nothing written;
 *   3. each pushed item is reached from the dragged one through BLOCKS
 *      relations between live items (400 `NOT_DOWNSTREAM`: this is not a
 *      general bulk-date tool), and its dates only move later: a date it has
 *      moves to the same day or later, at least one strictly, and no date is
 *      added or cleared (400 `PUSH_NOT_LATER`);
 *   4. every item open (409 `ITEM_CLOSED`), in a writable project (409
 *      `PROJECT_ARCHIVED`), its field set showing the dates written (400
 *      `FIELD_HIDDEN`; the dragged item's required dates not cleared, 400
 *      `FIELD_SET_UNMET`) and its start not after its due date (400
 *      `START_AFTER_DUE`);
 *   5. one versioned write per item (each version increases once; `sortKey`
 *      untouched), one `WORK_ITEM_UPDATED` per item naming both dates with
 *      their old and new values, the change's `rescheduleId` and, on a pushed
 *      item, `pushedBy`; one `WORK_ITEMS_RESCHEDULED` on the dragged item.
 *
 * Each item's watchers hear of its new dates, as after any change of dates,
 * and one whose new due date is near reminds its people at once (A12c).
 * A person's act only: an agent proposes a schedule change (roadmap 7.5b,
 * `schedule-change.ts`), and approving one is a write of its own, beside this
 * one. The two share what a change of several items' dates is: the locks and
 * their order ({@link lockForDates}), the versions ({@link staleAmong}), what
 * the rows must allow ({@link assertDatesWritable}) and the write with its
 * audit entries, bells and calendars ({@link writeDatesOfLocked}).
 */
import { randomUUID } from 'node:crypto';

import { logEvent } from '@/app-layer/events/audit';
import { visibleProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { assertCanEditWorkItems } from '@/app-layer/policies/pm/work-item';
import { WorkItemRelationRepository } from '@/app-layer/repositories/pm/WorkItemRelationRepository';
import { WorkItemRepository, type WorkItemGateRow } from '@/app-layer/repositories/pm/WorkItemRepository';
import { lockedSubset, type LockedWorkItemIds } from '@/app-layer/repositories/pm/work-item-locks';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateChangePhrase } from '@/lib/modules/pm/notification-sentences';
import { runInPmContext } from '@/lib/pm/db-context';
import { isClosedCategory, type FieldValues } from '@/lib/pm/work-items/field-sets';
import { RESCHEDULE_MAX } from '@/lib/pm/work-items/reschedule';

import { recordWorkItemEvent } from './automation-events';
import { ringDue, ringWatchers } from './bells';
import { syncCalendars } from './calendar-sync-enqueue';
import { checkWrite, loadFieldSets } from './field-set';
import { lockWorkItemGraph } from './work-item-graph-lock';
import { inWorkItemGraphQueue } from './work-item-graph-queue';
import { assertProjectWritable, assertStartNotAfterDue, dateOnly, keyOf, parseDateOnly, throwWriteConflict } from './work-item-shared';

const DATE_FIELDS = ['startDate', 'dueDate'] as const;
type DateField = (typeof DATE_FIELDS)[number];

/** One item's dates in {@link rescheduleWorkItems}: the version the caller read, and both dates as they are to be stored. */
export interface RescheduleDates {
    id: string;
    version: number;
    startDate: string | null;
    dueDate: string | null;
}

/** The dragged item and the items it pushes later. */
export interface RescheduleInput {
    dragged: RescheduleDates;
    pushed: readonly RescheduleDates[];
}

export interface RescheduleResult {
    rescheduleId: string;
    items: RescheduleDates[];
}

const datesOf = (item: Pick<WorkItemGateRow, DateField>): Record<DateField, string | null> => ({ startDate: dateOnly(item.startDate), dueDate: dateOnly(item.dueDate) });

/** The dates a change moves, by name. */
function changedDates(item: Pick<WorkItemGateRow, DateField>, to: RescheduleDates): DateField[] {
    const from = datesOf(item);
    return DATE_FIELDS.filter((f) => from[f] !== to[f]);
}

/**
 * A pushed item only moves later: each date it has moves to the same day or
 * later, at least one of them strictly, and it gains or loses no date (dates
 * are moved, never cleared, so no required date can empty).
 */
function movesLaterOnly(item: Pick<WorkItemGateRow, DateField>, to: RescheduleDates): boolean {
    const was = datesOf(item);
    let later = false;
    for (const f of DATE_FIELDS) {
        const from = was[f];
        const next = to[f];
        if ((from === null) !== (next === null)) return false;
        if (from === null || next === null) continue;
        if (next < from) return false;
        if (next > from) later = true;
    }
    return later;
}

/** Each item against its own type's field set in its own project, for the dates it writes. */
async function assertDatesShown(db: PrismaTx, ctx: RequestContext, changes: readonly RescheduleDates[], byId: ReadonlyMap<string, WorkItemGateRow>): Promise<void> {
    const byProject = new Map<string, RescheduleDates[]>();
    for (const c of changes) {
        const { projectId } = byId.get(c.id)!;
        byProject.set(projectId, [...(byProject.get(projectId) ?? []), c]);
    }
    for (const [projectId, group] of byProject) {
        // guardrail-allow: n+1 — one field-set read per project of the change (at most RESCHEDULE_MAX items).
        const sets = await loadFieldSets(db, ctx, group.map((c) => byId.get(c.id)!.typeId), projectId, null);
        for (const c of group) {
            const item = byId.get(c.id)!;
            const named: FieldValues = {};
            for (const f of changedDates(item, c)) named[f] = parseDateOnly(c[f]);
            checkWrite(sets.get(item.typeId)!, named, { open: true, subject: { kind: 'item', key: keyOf(item) } });
        }
    }
}

/** The rows a change of several items' dates holds, and those of them its writer sees. */
export interface HeldForDates {
    v: ProjectVisibility;
    locked: LockedWorkItemIds;
    byId: ReadonlyMap<string, WorkItemGateRow>;
}

/** FIRST the graph lock, then the rows in id order (decision 173), then the rows read. */
export async function lockForDates(db: PrismaTx, ctx: RequestContext, ids: readonly string[]): Promise<HeldForDates> {
    await lockWorkItemGraph(db, ctx.tenantId);
    const v = await visibleProjects(ctx, db);
    const locked = await WorkItemRepository.lockForWrite(db, ctx, ids);
    const items = await WorkItemRepository.listByIds(db, ctx, v, locked);
    return { v, locked, byId: new Map(items.map((i) => [i.id, i])) };
}

/** Those of the changes whose item is no longer at the version it was read at. */
export function staleAmong<C extends Pick<RescheduleDates, 'id' | 'version'>>(changes: readonly C[], byId: ReadonlyMap<string, Pick<WorkItemGateRow, 'version'>>): C[] {
    return changes.filter((c) => byId.get(c.id)!.version !== c.version);
}

/** Every item open, in a project that takes changes, its type showing the dates written, and none ending before it starts. */
export async function assertDatesWritable(db: PrismaTx, ctx: RequestContext, changes: readonly RescheduleDates[], byId: ReadonlyMap<string, WorkItemGateRow>): Promise<void> {
    const closed = changes.filter((c) => isClosedCategory(byId.get(c.id)!.stateCategory));
    if (closed.length > 0) {
        throw new ConflictError(`${keyOf(byId.get(closed[0]!.id)!)} is closed; its dates are history.`, {
            reason: 'ITEM_CLOSED',
            workItemIds: closed.map((c) => c.id),
        });
    }
    for (const c of changes) assertProjectWritable(byId.get(c.id)!.project);
    await assertDatesShown(db, ctx, changes, byId);
    for (const c of changes) assertStartNotAfterDue(c.startDate, c.dueDate, [c.id]);
}

/** What an item's audit entry says beside its dates. */
export interface DatesEntry {
    details: string;
    metadata: Readonly<Record<string, string>>;
}

/**
 * One versioned write an item, its audit entry (`entryOf`: what it says of this
 * item beside the dates) and what a change of dates tells: the item's watchers,
 * a due date that is near, the calendars that show it.
 */
export async function writeDatesOfLocked(
    db: PrismaTx,
    ctx: RequestContext,
    { v, locked, byId }: HeldForDates,
    changes: readonly RescheduleDates[],
    entryOf: (item: WorkItemGateRow) => DatesEntry,
): Promise<void> {
    const count = await WorkItemRepository.setDatesOfLocked(
        db,
        ctx,
        v,
        lockedSubset(locked, changes.map((c) => c.id)),
        changes.map((c) => ({ id: c.id, version: c.version, startDate: parseDateOnly(c.startDate), dueDate: parseDateOnly(c.dueDate) })),
    );
    if (count !== changes.length) await throwWriteConflict(db, ctx, v, changes[0]!.id);

    for (const c of changes) {
        const item = byId.get(c.id)!;
        const from = datesOf(item);
        const changedFields = changedDates(item, c);
        const { details, metadata } = entryOf(item);
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_UPDATED',
            entityType: 'WorkItem',
            entityId: c.id,
            details,
            detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'updated', changedFields },
            metadata: {
                changedFields,
                startDate: { from: from.startDate, to: c.startDate },
                dueDate: { from: from.dueDate, to: c.dueDate },
                ...metadata,
            },
        });
        recordWorkItemEvent(db, ctx, 'WORK_ITEM_UPDATED', item, { changed: changedFields });
        const dates = dateChangePhrase(Object.fromEntries(changedFields.map((f) => [f, c[f]])));
        if (dates) ringWatchers(db, ctx, c.id, 'updated', dates);
        if (changedFields.includes('dueDate')) ringDue(db, ctx, c.id, parseDateOnly(c.dueDate));
        syncCalendars(db, ctx, { workItemIds: [c.id] });
    }
}

export async function rescheduleWorkItems(ctx: RequestContext, input: RescheduleInput): Promise<RescheduleResult> {
    await assertCanEditWorkItems(ctx, input.dragged.id);
    const changes = [input.dragged, ...input.pushed];
    const ids = changes.map((c) => c.id);
    if (ids.length > RESCHEDULE_MAX) throw badRequest(`At most ${RESCHEDULE_MAX} work items at once.`, { reason: 'BULK_TOO_LARGE' });
    if (new Set(ids).size !== ids.length) throw badRequest('Each work item appears once.');
    const rescheduleId = randomUUID();
    // The workspace's graph turn before the transaction (Islestone's decision 254).
    return inWorkItemGraphQueue(ctx.tenantId, () =>
        runInPmContext(ctx, async (db) => {
            const held = await lockForDates(db, ctx, ids);
            const { byId } = held;
            if (changes.some((c) => !byId.has(c.id))) throw notFound('Work item not found');
            const dragged = byId.get(input.dragged.id)!;

            const stale = staleAmong(changes, byId);
            if (stale.length > 0) {
                throw new ConflictError('Some of these work items changed since you read them; nothing was moved.', {
                    reason: 'VERSION_CONFLICT',
                    workItemIds: stale.map((c) => c.id),
                    versions: Object.fromEntries(stale.map((c) => [c.id, byId.get(c.id)!.version])),
                });
            }

            const reached = await WorkItemRelationRepository.liveBlocksReach(db, ctx, dragged.id, input.pushed.map((p) => p.id));
            const notDownstream = input.pushed.filter((p) => !reached.has(p.id));
            if (notDownstream.length > 0) {
                throw badRequest(`${keyOf(byId.get(notDownstream[0]!.id)!)} is not downstream of ${keyOf(dragged)}.`, {
                    reason: 'NOT_DOWNSTREAM',
                    workItemIds: notDownstream.map((p) => p.id),
                });
            }
            const notLater = input.pushed.filter((p) => !movesLaterOnly(byId.get(p.id)!, p));
            if (notLater.length > 0) {
                throw badRequest(`${keyOf(byId.get(notLater[0]!.id)!)} may only move later, keeping the dates it has.`, {
                    reason: 'PUSH_NOT_LATER',
                    workItemIds: notLater.map((p) => p.id),
                });
            }

            await assertDatesWritable(db, ctx, changes, byId);
            await writeDatesOfLocked(db, ctx, held, changes, (item): DatesEntry => {
                if (item.id === dragged.id) return { details: `Changed the dates of ${keyOf(item)}`, metadata: { rescheduleId } };
                return { details: `Moved the dates of ${keyOf(item)}, pushed later by ${keyOf(dragged)}`, metadata: { rescheduleId, pushedBy: dragged.id } };
            });
            await logEvent(db, ctx, {
                action: 'WORK_ITEMS_RESCHEDULED',
                entityType: 'WorkItem',
                entityId: dragged.id,
                details: `Changed the dates of ${keyOf(dragged)} and moved ${input.pushed.length} items it pushes later`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'updated', changedFields: [...DATE_FIELDS] },
                metadata: { rescheduleId, pushedIds: input.pushed.map((p) => p.id), pushedCount: input.pushed.length },
            });
            return { rescheduleId, items: changes.map((c) => ({ id: c.id, version: c.version + 1, startDate: c.startDate, dueDate: c.dueDate })) };
        }),
    );
}
