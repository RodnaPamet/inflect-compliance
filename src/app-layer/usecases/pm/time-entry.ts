/**
 * The PM module's time entries and timer (Islestone modules A19c and A19d;
 * Islestone's `usecases/time-entry.ts`, its sub-phase 3.4b, ADR 0012 §2 and owner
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
 *   - **One timer per person per workspace** (decision 262): starting one
 *     stops and records the one that was on; the partial unique answers a
 *     race (409 `TIMER_ON`). A timer counts on the day it started in the
 *     browser's zone and at most 12 hours, with no job (decision 263); Stop
 *     records the whole minutes since it started, or fewer if the person
 *     says so; under 30 seconds it is discarded.
 *   - **Deletes are for good** (decision 277), the audit keeping the date and
 *     the minutes. Every audit entry names numbers, dates and ids, never the
 *     description.
 *   - **Who sees what** (decision 266): an item's entries to a `pm_time.view`
 *     holder, only one's own to a caller with `pm_time.track` alone; another
 *     member's week only with `pm_time.approve`. What an entry says of an item its
 *     reader does not see, theirs or another's: {@link entriesFor} (8.4b).
 *
 * A timer's act takes the person's timer lock first; then every write takes
 * the week's advisory lock (`timesheet:<workspace>:<person>:<Monday>`, both
 * weeks in date order for a move) before it reads a total; the timesheet's acts
 * (`./timesheet.ts`, A20a) take the same one, so a submit and an approval see a
 * settled week. A write into a submitted or approved week is refused by the
 * trigger `time_entry_week_frozen` (decision 270), answered 409
 * `TIMESHEET_FROZEN`. A new entry takes its project's billable default (decision
 * 271) unless the person says otherwise.
 */
import { logEvent } from '@/app-layer/events/audit';
import { fromEpochDay, isKnownTimeZone, todayIn } from '@/app-layer/domain/pm/schedule/calendar';
import { seesProject, visibleProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { assertCanReadOwnTime, assertCanTrackTime, assertCanRecordTime, mayApproveTime, mayRecordTime, mayTrackTime, mayViewTime } from '@/app-layer/policies/pm/time';
import { assertCanReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { ITEM_TIME_ORDER, TimeEntryRepository, WEEK_ENTRIES_TAKE, type TimeEntryPatch, type TimeEntryRow } from '@/app-layer/repositories/pm/TimeEntryRepository';
import { WorkItemRepository, type WorkItemGateRow } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { CreateTimeEntryInput, StartTimerInput, StopTimerInput, UpdateTimeEntryInput } from '@/app-layer/schemas/pm/time-entry.schemas';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { AppError, badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { todayClock } from '@/lib/pm/clock';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { computeKeysetPage, decodeCursor, InvalidCursorError } from '@/lib/pm/pagination';
import {
    TIME_LIMITS,
    timerMinutes,
    timerStoppedCounting,
    type RunningTimerData,
    type StoppedTimerData,
    type TimeEntryData,
    type TimeEntryItem,
    type TimeWeekData,
    type WorkItemTimeData,
} from '@/lib/pm/time/entries';
import { addDays, dateKeyOf, dateOnlyValue, weekDays, weekStartOf } from '@/lib/pm/time/week';
import { formatDuration } from '@/lib/pm/work-items/estimate';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { pmGate, refusePm } from './policy';
import { itemsOutOfSight, keyOf, loadVisibleItem, loadWritableItem } from './work-item-shared';

// ─── Refusals ───────────────────────────────────────────────────────

/** 409 `DAY_FULL`: the person's day would hold more than 24 hours. */
function dayFull(date: string, remainingMinutes: number): ConflictError {
    const details = { reason: 'DAY_FULL', date, remainingMinutes };
    if (remainingMinutes === 0) return new ConflictError(`${date} already holds 24 hours of time.`, details);
    return new ConflictError(`${date} holds only ${formatDuration(remainingMinutes)} more: a day holds at most 24 hours.`, details);
}

function timerOn(): ConflictError {
    return new ConflictError('Your timer is on; stop it first.', { reason: 'TIMER_ON' });
}

/** Another person's entry answers as a missing one (decision 267). */
function entryNotFound(): never {
    throw notFound('Time entry not found');
}

function versionConflict(current: TimeEntryRow, v: ProjectVisibility): ConflictError {
    return new ConflictError('The entry changed since you read it.', { reason: 'VERSION_CONFLICT', version: current.version, entry: toEntryData(current, v) });
}

/** 409 `TIMER_OFF`: none is on, or another tab stopped it first. */
function timerOff(): ConflictError {
    return new ConflictError('Your timer is not on.', { reason: 'TIMER_OFF' });
}

/**
 * Run a write of an entry. The trigger `time_entry_week_frozen` refuses one into
 * a SUBMITTED or APPROVED week (decision 270), raising `TIMESHEET_FROZEN:`; no
 * usecase reads the timesheet first, so its refusal becomes a 409 here.
 */
async function freezeAware<T>(write: Promise<T>): Promise<T> {
    try {
        return await write;
    } catch (err) {
        if (!(err instanceof Error) || !err.message.includes('TIMESHEET_FROZEN:')) throw err;
        throw new ConflictError('This week is submitted or approved: its time changes once it is taken back or returned.', { reason: 'TIMESHEET_FROZEN' });
    }
}

function isUniqueViolation(err: unknown): boolean {
    return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}

// ─── Locks ──────────────────────────────────────────────────────────

/** The week's lock key: the timesheet's acts (A20a) take the same one. */
export function timeWeekLockKey(tenantId: string, userId: string, weekStart: string): string {
    return `timesheet:${tenantId}:${userId}:${weekStart}`;
}

/** Lock the person's weeks holding `dates`, each once, in date order. */
export async function lockWeeks(db: PrismaTx, ctx: RequestContext, userId: string, dates: readonly string[]): Promise<void> {
    const weeks = [...new Set(dates.map(weekStartOf))].sort();
    for (const week of weeks) {
        // guardrail-allow: n+1 — at most two weeks (an entry moved from one to another), in date order.
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${timeWeekLockKey(ctx.tenantId, userId, week)}))`;
    }
}

/** The person's timer lock: two starts on two devices queue here (decision 262); the partial unique is the backstop. */
async function lockTimer(db: PrismaTx, ctx: RequestContext, userId: string): Promise<void> {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`time-timer:${ctx.tenantId}:${userId}`}))`;
}

// ─── Shapes ─────────────────────────────────────────────────────────

/** An entry to whoever sees its item. The project it was written in may be another one since (decision 261), and one they do not see. */
function toEntryData(row: TimeEntryRow, v: ProjectVisibility): TimeEntryData {
    return {
        id: row.id,
        userId: row.userId,
        workItemId: row.workItemId,
        projectId: seesProject(v, row.projectId) ? row.projectId : null,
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
        billableByDefault: row.project.timeBillableByDefault,
    };
}

/** What time's items read as: visible, or out of the reader's sight, or deleted (soft-deleted, or purged and so in no project). */
export async function itemsForTime(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, ids: readonly string[]): Promise<(id: string) => TimeEntryItem> {
    const distinct = [...new Set(ids)];
    const rows = distinct.length > 0 ? await WorkItemRepository.findVisibleByIds(db, ctx, v, distinct) : [];
    const items = new Map(rows.map((r) => [r.id, itemOf(r)]));
    const outside = await itemsOutOfSight(db, ctx, v, distinct.filter((id) => !items.has(id)));
    return (id) => items.get(id) ?? { kind: outside.has(id) ? 'hidden' : 'deleted' };
}

/**
 * Entries with their items, as their reader may know them (8.4b). Of an entry on an
 * item in a project they do not see they are told when, how long and whether it is
 * billed, so a week still adds up and may be approved; never the item, the project or
 * what was written beside the time. So it is with one's own after losing a project, as
 * with a comment one left there.
 */
export async function entriesFor(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, rows: readonly TimeEntryRow[]): Promise<Array<TimeEntryData & { item: TimeEntryItem }>> {
    const itemAt = await itemsForTime(db, ctx, v, rows.flatMap((r) => r.workItemId ?? []));
    return rows.map((row) => {
        const item = row.workItemId ? itemAt(row.workItemId) : { kind: seesProject(v, row.projectId) ? ('deleted' as const) : ('hidden' as const) };
        const data = toEntryData(row, v);
        return item.kind === 'hidden' ? { ...data, workItemId: null, projectId: null, description: null, item } : { ...data, item };
    });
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
async function assertDayHolds(db: PrismaTx, ctx: RequestContext, userId: string, date: string, minutes: number, exceptId?: string): Promise<void> {
    const used = await TimeEntryRepository.dayTotal(db, ctx, userId, dateOnlyValue(date), exceptId);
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
        await lockWeeks(db, ctx, ctx.userId, [input.workDate]);
        const item = await loadWritableItem(db, ctx, v, input.workItemId);
        await assertDayHolds(db, ctx, ctx.userId, input.workDate, input.minutes);
        const created = await freezeAware(TimeEntryRepository.create(db, ctx, {
            userId: ctx.userId,
            workItemId: item.id,
            projectId: item.projectId,
            workDate: dateOnlyValue(input.workDate),
            minutes: input.minutes,
            timerStartedAt: null,
            source: 'MANUAL',
            // The project's default (decision 271) unless the person says otherwise.
            billable: input.billable ?? item.project.timeBillableByDefault,
            description,
        }));
        await auditEntry(db, ctx, 'TIME_ENTRY_CREATED', created, `Added ${formatDuration(input.minutes)} on ${keyOf(item)} for ${input.workDate}`);
        return toEntryData(created, v);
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
        await lockWeeks(db, ctx, ctx.userId, [fromDate, toDate]);
        // Read again under the lock: the day's total is checked with the minutes the entry has now.
        const before = await TimeEntryRepository.get(db, ctx, id);
        if (!before) entryNotFound();
        // The entry's current item must still take time (decision 261), and so must a new one.
        const targetItemId = input.workItemId ?? before.workItemId;
        if (!targetItemId) throw new ConflictError("This entry's item was deleted; it can be deleted, not changed.", { reason: 'ITEM_DELETED' });
        const item = await loadWritableItem(db, ctx, v, targetItemId);
        if (before.version !== read.version) throw versionConflict(before, v);
        if (before.minutes === null) throw timerOn();
        const minutes = input.minutes ?? before.minutes;
        if (input.minutes !== undefined || input.workDate !== undefined) await assertDayHolds(db, ctx, ctx.userId, toDate, minutes, before.id);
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
        if (expectedVersion !== undefined && expectedVersion !== before.version) throw versionConflict(before, v);
        if (changed.length === 0) return toEntryData(before, v);
        const count = await freezeAware(TimeEntryRepository.updateVersioned(db, ctx, id, ctx.userId, before.version, patch));
        const after = await TimeEntryRepository.get(db, ctx, id);
        if (!after) entryNotFound();
        if (count === 0) throw versionConflict(after, v);
        await auditEntry(db, ctx, 'TIME_ENTRY_UPDATED', after, `Changed a time entry on ${keyOf(item)}`, {
            changedFields: changed,
            metadata: { fromWorkDate: fromDate, fromMinutes: before.minutes },
        });
        return toEntryData(after, v);
    });
}

/**
 * Delete one's own entry for good (decision 277): the audit keeps its date
 * and minutes. A running timer deleted this way is discarded.
 */
export async function deleteTimeEntry(ctx: RequestContext, id: string): Promise<void> {
    await assertCanRecordTime(ctx, id);
    await runInPmContext(ctx, async (db) => {
        const read = await TimeEntryRepository.get(db, ctx, id);
        if (!read || read.userId !== ctx.userId) entryNotFound();
        if (read.minutes === null) await lockTimer(db, ctx, ctx.userId);
        await lockWeeks(db, ctx, ctx.userId, [dateKeyOf(read.workDate)]);
        // A timer stopped meanwhile is an entry with minutes now: the audit names what is deleted.
        const before = read.minutes === null ? await TimeEntryRepository.get(db, ctx, id) : read;
        if (!before) entryNotFound();
        const count = await freezeAware(TimeEntryRepository.delete(db, ctx, id, ctx.userId));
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

// ─── The timer ──────────────────────────────────────────────────────

/**
 * Stop `running` with `stated` minutes or the minutes it counted: record it
 * (within the day's 24 hours), or discard it when it ran under 30 seconds.
 * The caller holds the timer lock. Returns the finished row, or null when
 * discarded.
 */
async function stopRunningInTx(
    db: PrismaTx,
    ctx: RequestContext,
    running: TimeEntryRow,
    opts: { stated?: number; now: Date; reason: 'stopped' | 'replaced' | 'member_removed' },
): Promise<TimeEntryRow | null> {
    const workDate = dateKeyOf(running.workDate);
    await lockWeeks(db, ctx, running.userId, [workDate]);
    const counted = timerMinutes(running.timerStartedAt!, opts.now);
    if (opts.stated !== undefined && opts.stated > counted) {
        const details = { reason: 'TIMER_MINUTES', countedMinutes: counted };
        if (counted === 0) throw badRequest('The timer counted under a minute; state that or less.', details);
        throw badRequest(`The timer counted ${formatDuration(counted)}; state that or less.`, details);
    }
    let minutes = opts.stated ?? counted;
    if (opts.reason === 'member_removed') {
        // The removal must not fail on a full day: what the day still holds is recorded, or nothing.
        const used = await TimeEntryRepository.dayTotal(db, ctx, running.userId, running.workDate, running.id);
        minutes = Math.min(minutes, Math.max(0, TIME_LIMITS.minutesMax - used));
    }
    if (minutes === 0) {
        await freezeAware(TimeEntryRepository.delete(db, ctx, running.id, running.userId));
        const details = counted === 0 ? 'Discarded a timer that ran under 30 seconds' : 'Discarded a timer whose day already holds 24 hours';
        await auditEntry(db, ctx, 'TIME_ENTRY_DELETED', running, details, { metadata: { discarded: true, reason: opts.reason } });
        return null;
    }
    if (opts.reason !== 'member_removed') await assertDayHolds(db, ctx, running.userId, workDate, minutes, running.id);
    const count = await freezeAware(TimeEntryRepository.finishTimer(db, ctx, running.id, running.userId, minutes));
    const finished = count === 0 ? null : await TimeEntryRepository.get(db, ctx, running.id);
    if (!finished) throw timerOff();
    await auditEntry(db, ctx, 'TIME_ENTRY_UPDATED', finished, `Stopped a timer at ${formatDuration(minutes)}`, {
        changedFields: ['minutes'],
        metadata: { countedMinutes: counted, reason: opts.reason },
    });
    return finished;
}

/**
 * Start a timer on an item (decision 262): in one transaction, stop and
 * record the person's timer if one is on, then start a new one dated today in
 * the browser's zone (decision 263).
 */
export async function startTimer(ctx: RequestContext, input: StartTimerInput): Promise<RunningTimerData> {
    await assertCanRecordTime(ctx);
    const zone = input.timeZone;
    if (!isKnownTimeZone(zone)) {
        throw badRequest(`${zone} is not a time zone (an IANA name such as Europe/Sofia).`, { reason: 'TIME_ZONE_UNKNOWN' });
    }
    const now = new Date();
    const today = fromEpochDay(todayIn(zone, todayClock(zone, now)));
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        await lockTimer(db, ctx, ctx.userId);
        const item = await loadWritableItem(db, ctx, v, input.workItemId);
        const running = await TimeEntryRepository.running(db, ctx, ctx.userId);
        // Both weeks (the running timer's and today's) in date order before either is touched.
        await lockWeeks(db, ctx, ctx.userId, running ? [dateKeyOf(running.workDate), today] : [today]);
        if (running) await stopRunningInTx(db, ctx, running, { now, reason: 'replaced' });
        let created: TimeEntryRow;
        try {
            created = await freezeAware(TimeEntryRepository.create(db, ctx, {
                userId: ctx.userId,
                workItemId: item.id,
                projectId: item.projectId,
                workDate: dateOnlyValue(today),
                minutes: null,
                timerStartedAt: now,
                source: 'TIMER',
                // The project's default (decision 271); changed on the entry once it is stopped.
                billable: item.project.timeBillableByDefault,
                description: null,
            }));
        } catch (err) {
            if (isUniqueViolation(err)) throw timerOn();
            throw err;
        }
        await auditEntry(db, ctx, 'TIME_ENTRY_CREATED', created, `Started a timer on ${keyOf(item)}`);
        return runningData(created, { ...toEntryData(created, v), item: itemOf(item) }, now);
    });
}

function runningData(row: TimeEntryRow, { item, ...entry }: TimeEntryData & { item: TimeEntryItem }, now: Date): RunningTimerData {
    return {
        entry,
        timerStartedAt: row.timerStartedAt!.toISOString(),
        item,
        serverNow: now.toISOString(),
        stoppedCounting: timerStoppedCounting(row.timerStartedAt!, now),
    };
}

/**
 * Stop the person's timer (decision 263): record the whole minutes it
 * counted (at most 12 hours), or `minutes` when the person states fewer; a
 * timer under 30 seconds is discarded (`{ entry: null }`).
 */
export async function stopTimer(ctx: RequestContext, input: StopTimerInput = {}): Promise<StoppedTimerData> {
    await assertCanRecordTime(ctx);
    const now = new Date();
    return runInPmContext(ctx, async (db) => {
        await lockTimer(db, ctx, ctx.userId);
        const running = await TimeEntryRepository.running(db, ctx, ctx.userId);
        if (!running) throw timerOff();
        const finished = await stopRunningInTx(db, ctx, running, { stated: input.minutes, now, reason: 'stopped' });
        if (!finished) return { entry: null, discarded: true };
        const [entry] = await entriesFor(db, ctx, await visibleProjects(ctx, db), [finished]);
        return { entry: entry!, discarded: false };
    });
}

/** The caller's running timer, if any, with its item (the module's frame reads it on focus). */
export async function getRunningTimer(ctx: RequestContext): Promise<{ timer: RunningTimerData | null }> {
    await assertCanTrackTime(ctx);
    const now = new Date();
    return runInPmContext(ctx, async (db) => {
        const running = await TimeEntryRepository.running(db, ctx, ctx.userId);
        if (!running) return { timer: null };
        const [entry] = await entriesFor(db, ctx, await visibleProjects(ctx, db), [running]);
        return { timer: runningData(running, entry!, now) };
    });
}

/**
 * Member removal, before it holds anything else: the locks that stopping the
 * member's timer takes, in the order every write of a timer takes them. A start
 * holds them while it asks for its item, which may be one the removal holds.
 */
export async function lockTimerOfMemberInTx(db: PrismaTx, ctx: RequestContext, userId: string): Promise<void> {
    await lockTimer(db, ctx, userId);
    const running = await TimeEntryRepository.running(db, ctx, userId);
    if (running) await lockWeeks(db, ctx, userId, [dateKeyOf(running.workDate)]);
}

/**
 * Member removal (the module's hook, in the removal's transaction): the
 * member's timer stops and is recorded within what its day still holds; their
 * entries stay (decision 277). Returns whether one was on.
 */
export async function stopTimerOfRemovedMemberInTx(db: PrismaTx, ctx: RequestContext, userId: string): Promise<boolean> {
    await lockTimer(db, ctx, userId);
    const running = await TimeEntryRepository.running(db, ctx, userId);
    if (!running) return false;
    await stopRunningInTx(db, ctx, running, { now: new Date(), reason: 'member_removed' });
    return true;
}

// ─── Reads ──────────────────────────────────────────────────────────

/**
 * A person's week (Monday to Sunday holding `week`): their entries with the
 * items' keys and titles, the day totals and the week's total (finished
 * entries only; a running timer is listed with no minutes). One's own with
 * `pm_time.track` or `pm_time.view`; another member's with `pm_time.approve` (decision 266).
 */
export async function getTimeWeek(ctx: RequestContext, input: { week: string; userId?: string }): Promise<TimeWeekData> {
    const userId = input.userId ?? ctx.userId;
    const own = userId === ctx.userId;
    if (own) {
        await assertCanReadOwnTime(ctx);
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
        const totals = new Map<string, number>();
        for (const r of rows) {
            const date = dateKeyOf(r.workDate);
            totals.set(date, (totals.get(date) ?? 0) + (r.minutes ?? 0));
        }
        const dayTotals = weekDays(weekStart).map((date) => ({ date, minutes: totals.get(date) ?? 0 }));
        return {
            userId,
            weekStart,
            entries: await entriesFor(db, ctx, v, rows),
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
    return runInPmReadContext(ctx, async (db) => {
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
            entries: page.items.map(({ user, ...row }) => ({ ...toEntryData(row, v), personName: user.name })),
            pageInfo: page.pageInfo,
            billableByDefault: item.project.timeBillableByDefault,
            viewer: { track: mayRecordTime(ctx) && !item.project.archivedAt, viewAll },
        };
        // The panel asks again as soon as an entry was made, so never a replica that may be behind.
    }, { primary: true });
}
