/**
 * The PM module's repeats, set by a person (Islestone module A7d; Islestone's
 * `usecases/recurrence.ts`, sub-phase 2.5d, same licensor; its owner
 * decisions 67 to 70).
 *
 * - One repeat per item, set on an item with a due date: the series' first
 *   date is that due date (occurrence 1 is the item itself). Setting,
 *   changing, holding or resuming takes `pm_work_items.create` and
 *   `pm_work_items.edit`; stopping takes `pm_work_items.edit`.
 * - Whoever sets or resumes a running repeat becomes its owner: the nightly
 *   `pm-work-item-recurrence` job makes each copy as them, re-resolved
 *   (`recurrence-run.ts`). The request never makes an occurrence; it stamps
 *   the next one, after the first date and not before today (in
 *   `NOTIFICATIONS_TZ`, through the clock seam) plus its lead days, so
 *   resuming skips what fell due while on hold and a run never counts a
 *   fresh repeat's dates as missed.
 * - A running repeat whose owner has no seat waits (8.1d): it makes nothing until
 *   they have one, or until somebody changes it and so becomes its owner.
 * - Stopping a repeat deletes the rule; its earlier items stay (the item's
 *   link is `ON DELETE SET NULL ("recurrenceId")`).
 *
 * Every write is audited.
 */
import { dayKey, fromDayKey } from '@/app-layer/domain/pm/cycle';
import { nextOccurrenceFrom, type RecurrenceRule } from '@/app-layer/domain/pm/recurrence';
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { logEvent } from '@/app-layer/events/audit';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanSetRepeats, maySetRepeats } from '@/app-layer/policies/pm/recurrence';
import { assertCanEditWorkItems, assertCanReadWorkItems, mayEditWorkItems } from '@/app-layer/policies/pm/work-item';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { RecurrenceRepository, type RecurrenceRow } from '@/app-layer/repositories/pm/RecurrenceRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { SetRecurrenceInput } from '@/app-layer/schemas/pm/recurrence.schemas';
import type { RequestContext } from '@/app-layer/types';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import type { RecurrenceData, WorkItemSeriesData } from '@/lib/pm/work-items/types';

import { cycleToday } from './cycle';
import { mayKnowOfSeats } from './person-refusal';
import { keyOf, loadWritableItem } from './work-item-shared';

export function toRecurrenceData(row: RecurrenceRow): RecurrenceData {
    return {
        id: row.id,
        frequency: row.frequency,
        interval: row.interval,
        weekdays: [...row.weekdays].sort((a, b) => a - b),
        firstOn: dayKey(row.firstOn),
        endsOn: row.endsOn ? dayKey(row.endsOn) : null,
        maxOccurrences: row.maxOccurrences,
        leadDays: row.leadDays,
        nextOccurrenceOn: row.nextOccurrenceOn ? dayKey(row.nextOccurrenceOn) : null,
        occurrenceCount: row.occurrenceCount,
        ownerUserId: row.ownerUserId,
        heldAt: row.heldAt ? row.heldAt.toISOString() : null,
        heldReason: row.heldReason,
    };
}

/** The domain rule of a stored row. */
export function ruleOf(row: Pick<RecurrenceRow, 'frequency' | 'interval' | 'weekdays' | 'firstOn' | 'endsOn' | 'maxOccurrences'>): RecurrenceRule {
    return { frequency: row.frequency, interval: row.interval, weekdays: row.weekdays, firstOn: row.firstOn, endsOn: row.endsOn, maxOccurrences: row.maxOccurrences };
}

/** An item's place in a series: the repeat set on it, and the series it is an occurrence of. */
export async function getWorkItemSeries(ctx: RequestContext, itemId: string): Promise<WorkItemSeriesData> {
    await assertCanReadWorkItems(ctx, itemId);
    return runInPmReadContext(ctx, async (db) => {
        const item = await WorkItemRepository.getById(db, ctx, await visibleProjects(ctx, db), itemId);
        if (!item) throw notFound('Work item not found');
        const rule = await RecurrenceRepository.getBySource(db, ctx, item.id);
        let occurrenceOf: WorkItemSeriesData['occurrenceOf'] = null;
        if (item.recurrenceId) {
            const series = await RecurrenceRepository.sourceOf(db, ctx, item.recurrenceId);
            if (series && !series.source.deletedAt) {
                occurrenceOf = {
                    id: series.source.id,
                    key: formatKey(series.source.project.keyPrefix, series.source.number),
                    occurrenceOn: item.occurrenceOn ? dayKey(item.occurrenceOn) : null,
                };
            }
        }
        const writable = item.project.archivedAt === null;
        const waits = rule !== null && rule.heldAt === null && mayKnowOfSeats(ctx) && (await PmMemberRepository.lackOnlyASeat(db, ctx, [rule.ownerUserId])).size > 0;
        return {
            rule: rule ? { ...toRecurrenceData(rule), ...(waits ? { ownerWithoutSeat: true as const } : {}) } : null,
            occurrenceOf,
            viewer: { set: writable && maySetRepeats(ctx), stop: writable && rule !== null && mayEditWorkItems(ctx) },
        };
    });
}

/**
 * Set, change, hold or resume the repeat on an item. A running repeat's
 * owner becomes the caller and its next date is recomputed from the item's
 * due date and today; a hold keeps the owner. Never makes an occurrence.
 */
export async function setWorkItemRecurrence(ctx: RequestContext, itemId: string, input: SetRecurrenceInput): Promise<RecurrenceData> {
    await assertCanSetRepeats(ctx, itemId);
    if (input.endsOn && input.maxOccurrences) throw badRequest('Give an end date or a number of times, not both.');
    const today = cycleToday();
    return runInPmContext(ctx, async (db) => {
        const item = await loadWritableItem(db, ctx, await visibleProjects(ctx, db), itemId);
        if (!item.dueDate) {
            throw new ConflictError('Give the work item a due date first: a repeat counts from it.', { reason: 'RECURRENCE_NEEDS_DUE_DATE' });
        }
        const firstOn = item.dueDate;
        const endsOn = input.endsOn ? fromDayKey(input.endsOn) : null;
        if (endsOn && endsOn.getTime() <= firstOn.getTime()) throw badRequest('A repeat ends after the work item is due.');
        const weekdays = input.frequency === 'WEEKLY' ? [...new Set(input.weekdays)].sort((a, b) => a - b) : [];
        const rule: RecurrenceRule = { frequency: input.frequency, interval: input.interval, weekdays, firstOn, endsOn, maxOccurrences: input.maxOccurrences ?? null };
        const existing = await RecurrenceRepository.getBySource(db, ctx, item.id);
        const hold = input.onHold === true;
        const now = new Date();
        const next = nextOccurrenceFrom(rule, today, input.leadDays);
        const data = {
            frequency: rule.frequency,
            interval: rule.interval,
            weekdays,
            firstOn,
            endsOn,
            maxOccurrences: rule.maxOccurrences,
            leadDays: input.leadDays,
            nextOccurrenceOn: next?.on ?? null,
            // A hold keeps the rule's owner; running it again makes the caller its owner (decision 70).
            ownerUserId: hold && existing ? existing.ownerUserId : ctx.userId,
            heldAt: hold ? (existing?.heldAt ?? now) : next ? null : now,
            heldReason: hold
                ? existing?.heldReason === 'HELD_BY_MEMBER' || !existing?.heldReason
                    ? ('HELD_BY_MEMBER' as const)
                    : existing.heldReason
                : next
                  ? null
                  : ('ENDED' as const),
        };
        let row: RecurrenceRow;
        if (existing) {
            await RecurrenceRepository.update(db, ctx, existing.id, data);
            row = (await RecurrenceRepository.getById(db, ctx, existing.id))!;
        } else {
            row = await RecurrenceRepository.create(db, ctx, item.id, data);
        }
        const action = !existing
            ? 'RECURRENCE_SET'
            : hold && !existing.heldAt
              ? 'RECURRENCE_HELD'
              : !hold && existing.heldAt && row.heldAt === null
                ? 'RECURRENCE_RESUMED'
                : 'RECURRENCE_UPDATED';
        const verb = { RECURRENCE_SET: 'Set a repeat on', RECURRENCE_HELD: 'Put on hold the repeat of', RECURRENCE_RESUMED: 'Resumed the repeat of', RECURRENCE_UPDATED: 'Changed the repeat of' }[action];
        await logEvent(db, ctx, {
            action,
            entityType: 'WorkItemRecurrence',
            entityId: row.id,
            details: `${verb} ${keyOf(item)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItemRecurrence', operation: existing ? 'updated' : 'created', summary: action },
            metadata: {
                sourceWorkItemId: item.id,
                frequency: row.frequency,
                interval: row.interval,
                nextOccurrenceOn: row.nextOccurrenceOn ? dayKey(row.nextOccurrenceOn) : null,
                ownerUserId: row.ownerUserId,
                ...(row.heldReason ? { heldReason: row.heldReason } : {}),
            },
        });
        return toRecurrenceData(row);
    });
}

/** Stop a repeat: the rule goes; the items it made stay, no longer linked to it. */
export async function removeWorkItemRecurrence(ctx: RequestContext, itemId: string): Promise<{ removed: true }> {
    await assertCanEditWorkItems(ctx, itemId);
    return runInPmContext(ctx, async (db) => {
        const item = await loadWritableItem(db, ctx, await visibleProjects(ctx, db), itemId);
        const rule = await RecurrenceRepository.getBySource(db, ctx, item.id);
        if (!rule) throw notFound('This work item does not repeat.');
        await RecurrenceRepository.delete(db, ctx, rule.id);
        await logEvent(db, ctx, {
            action: 'RECURRENCE_REMOVED',
            entityType: 'WorkItemRecurrence',
            entityId: rule.id,
            details: `Stopped the repeat of ${keyOf(item)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItemRecurrence', operation: 'deleted', summary: 'RECURRENCE_REMOVED' },
            metadata: { sourceWorkItemId: item.id, occurrenceCount: rule.occurrenceCount },
        });
        return { removed: true as const };
    });
}
