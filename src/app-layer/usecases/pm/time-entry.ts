/**
 * The PM module's time entries (Islestone module A19c; Islestone's
 * `usecases/time-entry.ts`, its sub-phase 3.4b, ADR 0012 §2 and owner
 * decisions 260 to 267, 277 and 278, same licensor). The only module that
 * writes `TimeEntry` (`tests/guards/pm-time-entry-write-seam.test.ts`).
 *
 *   - **A person's own statement** (decisions 267 and 278): every write is
 *     the signed-in person's, for themselves, never an API key, an agent or a
 *     job (refused with an audited 403, `NOT_A_PERSON`), and never on another
 *     person's entry (404: it is not theirs to see as an entry to change). The
 *     CHECK `TimeEntry_own_time` holds the author.
 *   - **Always one work item** (decision 260): live, in a live project the
 *     person can see; closed items are allowed, an archived project is 409
 *     `PROJECT_ARCHIVED` (decision 261). `projectId` is the item's project
 *     when the entry is written and stays when the item moves.
 *   - **To the minute** (decision 264): 1 to 1,440 minutes, and a person's
 *     day at most 1,440 (409 `DAY_FULL`, checked under the week's lock).
 *   - **Deletes are for good** (decision 277), the audit keeping the date and
 *     the minutes. Every audit entry names numbers, dates and ids, never the
 *     description.
 *   - **Who sees what** (decision 266): an item's entries to a `pm_time.view`
 *     holder, only one's own to a caller with `pm_time.track` alone; another
 *     member's week only with `pm_time.approve`.
 *
 * Every write takes the week's advisory lock
 * (`timesheet:<workspace>:<person>:<Monday>`, both weeks in date order for a
 * move) before it reads a total; A20's submit and approval take the same one.
 * The timer (start, stop, the running one, and its stop when a member is
 * removed) is A19d's; the week's freeze, a project's billable default and
 * rates are A20's, so a new entry is billable only when the person says so.
 */
import { logEvent } from '@/app-layer/events/audit';
import { visibleProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { assertCanTrackTime, assertCanRecordTime, mayApproveTime, mayRecordTime, mayTrackTime, mayViewTime } from '@/app-layer/policies/pm/time';
import { assertCanReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { ITEM_TIME_ORDER, TimeEntryRepository, WEEK_ENTRIES_TAKE, type TimeEntryPatch, type TimeEntryRow } from '@/app-layer/repositories/pm/TimeEntryRepository';
import { WorkItemRepository, type WorkItemGateRow } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { CreateTimeEntryInput, UpdateTimeEntryInput } from '@/app-layer/schemas/pm/time-entry.schemas';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { AppError, badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { runInPmContext } from '@/lib/pm/db-context';
import { computeKeysetPage, decodeCursor, InvalidCursorError } from '@/lib/pm/pagination';
import { TIME_LIMITS, type TimeEntryData, type TimeEntryItem, type TimeWeekData, type WorkItemTimeData } from '@/lib/pm/time/entries';
import { addDays, dateKeyOf, dateOnlyValue, weekDays, weekStartOf } from '@/lib/pm/time/week';
import { formatDuration } from '@/lib/pm/work-items/estimate';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { pmGate, refusePm } from './policy';
import { keyOf, loadVisibleItem, loadWritableItem } from './work-item-shared';

// ─── Refusals ───────────────────────────────────────────────────────

/** 409 `DAY_FULL`: the person's day would hold more than 24 hours. */
function dayFull(date: string, remainingMinutes: number): ConflictError {
    const details = { reason: 'DAY_FULL', date, remainingMinutes };
    if (remainingMinutes === 0) return new ConflictError(`${date} already holds 24 hours of time.`, details);
    return new ConflictError(`${date} holds only ${formatDuration(remainingMinutes)} more: a day holds at most 24 hours.`, details);
}

/** Another person's entry answers as a missing one (decision 267). */
function entryNotFound(): never {
    throw notFound('Time entry not found');
}

function versionConflict(current: TimeEntryRow): ConflictError {
    return new ConflictError('The entry changed since you read it.', { reason: 'VERSION_CONFLICT', version: current.version, entry: toEntryData(current) });
}

// ─── The week's lock ────────────────────────────────────────────────

/** The week's lock key: A20's submit and approval take the same one. */
export function timeWeekLockKey(tenantId: string, userId: string, weekStart: string): string {
    return `timesheet:${tenantId}:${userId}:${weekStart}`;
}

/** Lock the caller's weeks holding `dates`, each once, in date order. */
async function lockWeeks(db: PrismaTx, ctx: RequestContext, dates: readonly string[]): Promise<void> {
    const weeks = [...new Set(dates.map(weekStartOf))].sort();
    for (const week of weeks) {
        // guardrail-allow: n+1 — at most two weeks (an entry moved from one to another), in date order.
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${timeWeekLockKey(ctx.tenantId, ctx.userId, week)}))`;
    }
}

// ─── Shapes ─────────────────────────────────────────────────────────

function toEntryData(row: TimeEntryRow): TimeEntryData {
    return {
        id: row.id,
        userId: row.userId,
        workItemId: row.workItemId,
        projectId: row.projectId,
        workDate: dateKeyOf(row.workDate),
        minutes: row.minutes,
        source: row.source,
        billable: row.billable,
        description: row.description,
        version: row.version,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    };
}

function itemOf(row: WorkItemGateRow): TimeEntryItem {
    return {
        kind: 'visible',
        id: row.id,
        key: keyOf(row),
        title: row.title,
        projectId: row.projectId,
        closed: row.stateCategory === 'DONE' || row.stateCategory === 'CANCELLED',
    };
}

/** What an entry's item reads as: visible, or deleted (purged or soft-deleted), or out of the reader's sight. */
function itemFor(workItemId: string | null, items: ReadonlyMap<string, TimeEntryItem>, v: ProjectVisibility): TimeEntryItem {
    if (!workItemId) return { kind: 'deleted' };
    return items.get(workItemId) ?? (v.kind === 'ALL' ? { kind: 'deleted' } : { kind: 'hidden' });
}

// ─── Inputs ─────────────────────────────────────────────────────────

/** The stored description: sanitised, trimmed, NULL when empty; the plaintext at most 2,000 characters. */
function descriptionOf(raw: string | null | undefined): string | null {
    if (raw === undefined || raw === null) return null;
    const clean = sanitizePlainText(raw).trim();
    if (clean.length > TIME_LIMITS.descriptionMax) {
        throw badRequest(`A description is at most ${TIME_LIMITS.descriptionMax} characters.`, { reason: 'TIME_DESCRIPTION_LENGTH' });
    }
    return clean.length > 0 ? clean : null;
}

/** Refuse a day that would hold more than 24 hours with `minutes` added. The caller holds the week's lock. */
async function assertDayHolds(db: PrismaTx, ctx: RequestContext, date: string, minutes: number, exceptId?: string): Promise<void> {
    const used = await TimeEntryRepository.dayTotal(db, ctx, ctx.userId, dateOnlyValue(date), exceptId);
    if (used + minutes > TIME_LIMITS.minutesMax) throw dayFull(date, Math.max(0, TIME_LIMITS.minutesMax - used));
}

async function auditEntry(
    db: PrismaTx,
    ctx: RequestContext,
    action: 'TIME_ENTRY_CREATED' | 'TIME_ENTRY_UPDATED' | 'TIME_ENTRY_DELETED',
    row: TimeEntryRow,
    details: string,
    extra: { changedFields?: string[]; metadata?: Record<string, unknown> } = {},
): Promise<void> {
    const operation = action === 'TIME_ENTRY_CREATED' ? 'created' : action === 'TIME_ENTRY_UPDATED' ? 'updated' : 'deleted';
    await logEvent(db, ctx, {
        action,
        entityType: 'TimeEntry',
        entityId: row.id,
        details,
        detailsJson: {
            category: 'entity_lifecycle',
            entityName: 'TimeEntry',
            operation,
            ...(extra.changedFields ? { changedFields: extra.changedFields } : {}),
        },
        // Numbers, dates and ids: never the description.
        metadata: {
            workItemId: row.workItemId,
            projectId: row.projectId,
            workDate: dateKeyOf(row.workDate),
            minutes: row.minutes,
            billable: row.billable,
            timer: row.source === 'TIMER',
            ...extra.metadata,
        },
    });
}

// ─── Add, change, delete ────────────────────────────────────────────

/** Add time to an item by hand (`pm_time.track`, a person). */
export async function addTimeEntry(ctx: RequestContext, input: CreateTimeEntryInput): Promise<TimeEntryData> {
    await assertCanRecordTime(ctx);
    const description = descriptionOf(input.description);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        await lockWeeks(db, ctx, [input.workDate]);
        const item = await loadWritableItem(db, ctx, v, input.workItemId);
        await assertDayHolds(db, ctx, input.workDate, input.minutes);
        const created = await TimeEntryRepository.create(db, ctx, {
            userId: ctx.userId,
            workItemId: item.id,
            projectId: item.projectId,
            workDate: dateOnlyValue(input.workDate),
            minutes: input.minutes,
            timerStartedAt: null,
            source: 'MANUAL',
            billable: input.billable ?? false,
            description,
        });
        await auditEntry(db, ctx, 'TIME_ENTRY_CREATED', created, `Added ${formatDuration(input.minutes)} on ${keyOf(item)} for ${input.workDate}`);
        return toEntryData(created);
    });
}

/** Change one's own finished entry (`If-Match` optional; 409 `VERSION_CONFLICT`). */
export async function updateTimeEntry(ctx: RequestContext, id: string, input: UpdateTimeEntryInput, expectedVersion?: number): Promise<TimeEntryData> {
    await assertCanRecordTime(ctx, id);
    const description = input.description === undefined ? undefined : descriptionOf(input.description);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const read = await TimeEntryRepository.get(db, ctx, id);
        if (!read || read.userId !== ctx.userId) entryNotFound();
        const fromDate = dateKeyOf(read.workDate);
        const toDate = input.workDate ?? fromDate;
        await lockWeeks(db, ctx, [fromDate, toDate]);
        // Read again under the lock: the day's total is checked with the minutes the entry has now.
        const before = await TimeEntryRepository.get(db, ctx, id);
        if (!before) entryNotFound();
        if (before.version !== read.version) throw versionConflict(before);
        if (before.minutes === null) throw new ConflictError('Your timer is on; stop it first.', { reason: 'TIMER_ON' });
        // The entry's current item must still take time (decision 261), and so must a new one.
        const targetItemId = input.workItemId ?? before.workItemId;
        if (!targetItemId) throw new ConflictError("This entry's item was deleted; it can be deleted, not changed.", { reason: 'ITEM_DELETED' });
        const item = await loadWritableItem(db, ctx, v, targetItemId);
        const minutes = input.minutes ?? before.minutes;
        if (input.minutes !== undefined || input.workDate !== undefined) await assertDayHolds(db, ctx, toDate, minutes, before.id);
        const patch: TimeEntryPatch = {};
        const changed: string[] = [];
        if (input.workItemId !== undefined && input.workItemId !== before.workItemId) {
            patch.workItemId = item.id;
            changed.push('workItemId');
            // The project follows a NEW item (decision 261 keeps it on a move, not on a re-pick).
            if (item.projectId !== before.projectId) {
                patch.projectId = item.projectId;
                changed.push('projectId');
            }
        }
        if (input.workDate !== undefined && input.workDate !== fromDate) {
            patch.workDate = dateOnlyValue(input.workDate);
            changed.push('workDate');
        }
        if (input.minutes !== undefined && input.minutes !== before.minutes) {
            patch.minutes = input.minutes;
            changed.push('minutes');
        }
        if (input.billable !== undefined && input.billable !== before.billable) {
            patch.billable = input.billable;
            changed.push('billable');
        }
        if (description !== undefined && description !== before.description) {
            patch.description = description;
            changed.push('description');
        }
        if (expectedVersion !== undefined && expectedVersion !== before.version) throw versionConflict(before);
        if (changed.length === 0) return toEntryData(before);
        const count = await TimeEntryRepository.updateVersioned(db, ctx, id, ctx.userId, before.version, patch);
        const after = await TimeEntryRepository.get(db, ctx, id);
        if (!after) entryNotFound();
        if (count === 0) throw versionConflict(after);
        await auditEntry(db, ctx, 'TIME_ENTRY_UPDATED', after, `Changed a time entry on ${keyOf(item)}`, {
            changedFields: changed,
            metadata: { fromWorkDate: fromDate, fromMinutes: before.minutes },
        });
        return toEntryData(after);
    });
}

/** Delete one's own entry for good (decision 277): the audit keeps its date and minutes. */
export async function deleteTimeEntry(ctx: RequestContext, id: string): Promise<void> {
    await assertCanRecordTime(ctx, id);
    await runInPmContext(ctx, async (db) => {
        const before = await TimeEntryRepository.get(db, ctx, id);
        if (!before || before.userId !== ctx.userId) entryNotFound();
        await lockWeeks(db, ctx, [dateKeyOf(before.workDate)]);
        const count = await TimeEntryRepository.delete(db, ctx, id, ctx.userId);
        if (count === 0) entryNotFound();
        await auditEntry(
            db,
            ctx,
            'TIME_ENTRY_DELETED',
            before,
            before.minutes === null ? 'Discarded a timer' : `Deleted ${formatDuration(before.minutes)} of time for ${dateKeyOf(before.workDate)}`,
            before.minutes === null ? { metadata: { discarded: true } } : {},
        );
    });
}

// ─── Reads ──────────────────────────────────────────────────────────

/**
 * A person's week (Monday to Sunday holding `week`): their entries with the
 * items' keys and titles, the day totals and the week's total (finished
 * entries only; a running timer is listed with no minutes). One's own with
 * `pm_time.track`; another member's with `pm_time.approve` (decision 266).
 */
export async function getTimeWeek(ctx: RequestContext, input: { week: string; userId?: string }): Promise<TimeWeekData> {
    const userId = input.userId ?? ctx.userId;
    const own = userId === ctx.userId;
    if (own) {
        await assertCanTrackTime(ctx);
    } else {
        await pmGate(ctx);
        if (!mayApproveTime(ctx)) {
            await refusePm(ctx, 'TimeEntry', userId, 'TIME_APPROVE_REQUIRED', "Another member's week is read by whoever approves weeks.");
        }
    }
    const weekStart = weekStartOf(input.week);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const rows = await TimeEntryRepository.listForPerson(db, ctx, userId, dateOnlyValue(weekStart), dateOnlyValue(addDays(weekStart, 6)));
        if (rows.length > WEEK_ENTRIES_TAKE) {
            throw new AppError(`This week holds more than ${WEEK_ENTRIES_TAKE} entries.`, 'TIME_WEEK_TOO_LARGE', 422, true, { reason: 'TIME_WEEK_TOO_LARGE', limit: WEEK_ENTRIES_TAKE });
        }
        const itemIds = [...new Set(rows.map((r) => r.workItemId).filter((id): id is string => id !== null))];
        const visible = itemIds.length > 0 ? await WorkItemRepository.findVisibleByIds(db, ctx, v, itemIds) : [];
        const items = new Map<string, TimeEntryItem>(visible.map((i) => [i.id, itemOf(i)]));
        const totals = new Map<string, number>();
        for (const r of rows) {
            const date = dateKeyOf(r.workDate);
            totals.set(date, (totals.get(date) ?? 0) + (r.minutes ?? 0));
        }
        const dayTotals = weekDays(weekStart).map((date) => ({ date, minutes: totals.get(date) ?? 0 }));
        return {
            userId,
            weekStart,
            entries: rows.map((r) => ({ ...toEntryData(r), item: itemFor(r.workItemId, items, v) })),
            dayTotals,
            totalMinutes: dayTotals.reduce((sum, d) => sum + d.minutes, 0),
            viewer: { edit: own && mayRecordTime(ctx) },
        };
    });
}

/**
 * An item's time (decision 266): its total and the caller's own, and its
 * finished entries newest first, a page of 50. A `pm_time.view` holder sees
 * everyone's entries and the total; a caller with `pm_time.track` alone sees
 * only their own.
 */
export async function getWorkItemTime(ctx: RequestContext, workItemId: string, input: { cursor?: string } = {}): Promise<WorkItemTimeData> {
    await assertCanReadWorkItems(ctx, workItemId);
    const viewAll = mayViewTime(ctx);
    if (!viewAll && !mayTrackTime(ctx)) {
        await refusePm(ctx, 'WorkItem', workItemId, 'TIME_VIEW_REQUIRED', 'You do not have permission to see time.');
    }
    let cursor;
    try {
        cursor = input.cursor ? decodeCursor(input.cursor, ITEM_TIME_ORDER) : undefined;
    } catch (err) {
        if (err instanceof InvalidCursorError) throw badRequest('That page cursor is not valid.', { reason: 'INVALID_CURSOR' });
        throw err;
    }
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const item = await loadVisibleItem(db, ctx, v, workItemId);
        // One transaction client: the two reads run one after the other.
        const totals = await TimeEntryRepository.itemTotals(db, ctx, workItemId, ctx.userId);
        const rows = await TimeEntryRepository.itemPage(db, ctx, workItemId, { limit: TIME_LIMITS.itemPage, cursor, ...(viewAll ? {} : { onlyUserId: ctx.userId }) });
        const page = computeKeysetPage(rows, TIME_LIMITS.itemPage, ITEM_TIME_ORDER);
        return {
            workItemId,
            totalMinutes: viewAll ? totals.total : null,
            ownMinutes: totals.own,
            entries: page.items.map(({ user, ...row }) => ({ ...toEntryData(row), personName: user.name })),
            pageInfo: page.pageInfo,
            viewer: { track: mayRecordTime(ctx) && !item.project.archivedAt, viewAll },
        };
    });
}
