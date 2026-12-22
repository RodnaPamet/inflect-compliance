/**
 * Time off in the PM module (Islestone module A21a; Islestone's `time-off.ts`,
 * sub-phase 3.5a, same licensor; its ADR 0013 §2 and §3 and owner decisions 286
 * to 289, 298, 300 and 303). The only module that writes `TimeOff`.
 *
 *   - **One row per person and date** (decision 286): hours off (1 to 1,439
 *     minutes) or the whole day (NULL), with a type, VACATION, SICK or OTHER. A
 *     range typed in the browser arrives as its dates; each date may then be
 *     changed or removed on its own. A date already holding time off is
 *     replaced, naming the version the browser read.
 *   - **Who** (decision 288): the person (`pm_workload.time_off`), or a holder of
 *     `pm_workload.manage` for anyone (an audited 403 otherwise). Nobody approves
 *     it. A signed-in person only (`NOT_A_PERSON`).
 *   - **The type is held apart** (decision 287): read only for the person and
 *     holders of `pm_workload.manage` (the key is absent for everyone else),
 *     never audited, logged or notified: `TIME_OFF_SET` and `TIME_OFF_REMOVED`
 *     carry dates and hours only, and the bell names who and the dates.
 *   - **Locks.** Every write takes the person's advisory lock FIRST, then the
 *     membership `FOR KEY SHARE` (a person who is gone is a 400), then reads the
 *     dates it names; every date it changes carries the version the browser read
 *     (none for a new date), and one mismatch refuses the whole write, 409
 *     `VERSION_CONFLICT` naming the dates.
 *   - **Kept for the workspace's life** (decision 289): no job deletes time off;
 *     a removed member's goes with the membership (its cascading key).
 *   - **The bell** (decision 300): when the writer is not the person.
 */
import { fromEpochDay, isWorkingDay, isoWeekday, toEpochDay, type EpochDay, type IsoWeekday } from '@/app-layer/domain/pm/schedule/calendar';
import { rowInForce } from '@/app-layer/domain/pm/workload/capacity';
import { logEvent } from '@/app-layer/events/audit';
import { assertCanViewWorkload, assertCanWriteTimeOff, mayReadTimeOffType } from '@/app-layer/policies/pm/workload';
import { TimeOffRepository, type TimeOffDayRead, type TimeOffDayRow } from '@/app-layer/repositories/pm/TimeOffRepository';
import { WorkloadRepository } from '@/app-layer/repositories/pm/WorkloadRepository';
import type { RemoveTimeOffDaysInput, SetTimeOffDaysInput } from '@/app-layer/schemas/pm/workload.schemas';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { AppError, ConflictError, badRequest } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { dateKeyOf, dateOnlyValue } from '@/lib/pm/time/week';
import { WORKLOAD_LIMITS } from '@/lib/pm/workload/time-off';
import type { TimeOffData, TimeOffDayData, TimeOffWriteResult } from '@/lib/pm/workload/types';

import { ringTimeOffChanged } from './bells';
import { loadWorkloadPerson, lockActivePerson, todayOfCalendars } from './workload-shared';
import { resolveWorkingCalendars, type ResolvedCalendar, type WorkingCalendarSet } from './working-calendar';

/** The type is present only when the row carries it (decision 287): the key is ABSENT otherwise, never null. */
function toDayData({ userId, day, minutes, version, updatedByUserId, type }: TimeOffDayRead): TimeOffDayData {
    return { userId, day: dateKeyOf(day), minutes, version, updatedByUserId, ...(type === undefined ? {} : { type }) };
}

/** The dates a refused write names, with what is stored now (hours and versions, never a type). */
function versionConflict(days: string[], current: readonly TimeOffDayRow[]): ConflictError {
    return new ConflictError('Time off on some of these dates changed since you read it.', { reason: 'VERSION_CONFLICT', days, current: current.map(toDayData) });
}

function assertDistinct(days: readonly { day: string }[]): void {
    if (new Set(days.map((d) => d.day)).size !== days.length) throw badRequest('Name each date once.', { reason: 'DUPLICATE_DAY' });
}

// ─── Reads ──────────────────────────────────────────────────────────

/** The person's calendar in force at `day`: the team named by their capacity row, else the workspace's. */
async function personCalendar(db: PrismaTx, ctx: RequestContext, calendars: WorkingCalendarSet, userId: string, day: EpochDay): Promise<ResolvedCalendar> {
    const rows = await WorkloadRepository.historyOf(db, ctx, userId);
    const row = rowInForce(
        rows.map((r) => ({ effectiveFrom: toEpochDay(r.effectiveFrom), weeklyMinutes: r.weeklyMinutes, calendarTeamId: r.calendarTeamId })),
        day,
    );
    return calendars.forTeam(row?.calendarTeamId);
}

export interface TimeOffWindowData extends TimeOffData {
    /** The person's working weekdays and the holidays in the window, for the dialog's preview of working days. */
    calendar: { workingWeekdays: IsoWeekday[]; holidays: string[] };
}

/** One person's time off in `[from, to]` (`pm_workload.view`); the type only for the person and `pm_workload.manage`. */
export async function listTimeOff(ctx: RequestContext, input: { from: string; to: string; userId?: string }): Promise<TimeOffWindowData> {
    await assertCanViewWorkload(ctx, 'TimeOff');
    const userId = input.userId ?? ctx.userId;
    const from = toEpochDay(input.from);
    const to = toEpochDay(input.to);
    if (to < from || to - from + 1 > WORKLOAD_LIMITS.timeOffReadDays) {
        throw badRequest(`A time-off window is 1 to ${WORKLOAD_LIMITS.timeOffReadDays} days.`, { reason: 'TIME_OFF_RANGE' });
    }
    const typeShown = mayReadTimeOffType(ctx, userId);
    return runInPmReadContext(ctx, async (db) => {
        await loadWorkloadPerson(db, ctx, userId);
        // One row a date, so the window's length bounds the read.
        const rows = await TimeOffRepository.listDays(db, ctx, userId, { from: dateOnlyValue(input.from), to: dateOnlyValue(input.to) }, WORKLOAD_LIMITS.timeOffReadRows + 1, typeShown);
        if (rows.length > WORKLOAD_LIMITS.timeOffReadRows) {
            throw new AppError(`This window holds more than ${WORKLOAD_LIMITS.timeOffReadRows} dates of time off.`, 'TIME_OFF_TOO_LARGE', 422, true, { reason: 'TIME_OFF_TOO_LARGE', limit: WORKLOAD_LIMITS.timeOffReadRows });
        }
        // Every calendar of the workspace in one read (bounded): today's zone and the person's calendar.
        const calendars = await resolveWorkingCalendars(db, ctx);
        const { spec, compiled } = await personCalendar(db, ctx, calendars, userId, Math.max(todayOfCalendars(calendars).today, from));
        const holidays: string[] = [];
        for (let d = from; d <= to; d += 1) if (compiled.mask[isoWeekday(d)] === true && !isWorkingDay(compiled, d)) holidays.push(fromEpochDay(d));
        return { userId, from: input.from, to: input.to, typeShown, days: rows.map(toDayData), calendar: { workingWeekdays: [...spec.workingWeekdays], holidays } };
    });
}

// ─── Writes ─────────────────────────────────────────────────────────

/** The person's lock, their membership, and what is stored on the dates a write names. */
async function lockDates(db: PrismaTx, ctx: RequestContext, userId: string, days: readonly { day: string }[]) {
    await TimeOffRepository.lockPerson(db, ctx, userId);
    await lockActivePerson(db, ctx, userId);
    const existing = await TimeOffRepository.daysOf(db, ctx, userId, days.map((d) => dateOnlyValue(d.day)));
    return { existing, byDay: new Map(existing.map((r) => [dateKeyOf(r.day), r])) };
}

/** Record or replace dates of time off (one batch, all or nothing). */
export async function setTimeOffDays(ctx: RequestContext, input: SetTimeOffDaysInput): Promise<TimeOffWriteResult> {
    const userId = input.userId ?? ctx.userId;
    await assertCanWriteTimeOff(ctx, userId);
    assertDistinct(input.days);
    return runInPmContext(ctx, async (db) => {
        const { existing, byDay } = await lockDates(db, ctx, userId, input.days);
        // The version read, and none for a date that held nothing.
        const moved = input.days.filter((d) => d.version !== byDay.get(d.day)?.version).map((d) => d.day);
        if (moved.length > 0) throw versionConflict(moved.sort(), existing);

        const added = input.days.filter((d) => !byDay.has(d.day));
        await TimeOffRepository.insertMany(db, ctx, added.map((d) => ({ userId, day: dateOnlyValue(d.day), minutes: d.minutes, type: d.type, actorUserId: ctx.userId })));
        for (const d of input.days) {
            const row = byDay.get(d.day);
            if (!row) continue;
            // guardrail-allow: n+1 — at most 366 dates of one person, each a versioned write under the person's lock.
            const count = await TimeOffRepository.replaceDay(db, ctx, row.id, row.version, { minutes: d.minutes, type: d.type, actorUserId: ctx.userId });
            if (count !== 1) throw versionConflict([d.day], existing);
        }
        const days = [...input.days].sort((a, b) => (a.day < b.day ? -1 : 1));
        const dates = days.map((d) => d.day);
        await logEvent(db, ctx, {
            action: 'TIME_OFF_SET',
            entityType: 'TimeOff',
            entityId: userId,
            details: `Time off set on ${days.length} date${days.length === 1 ? '' : 's'}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'TimeOff', operation: added.length === days.length ? 'created' : 'updated', changedFields: ['minutes'] },
            // Dates and hours, NEVER a type (decision 287): minutes NULL is the whole day.
            metadata: {
                userId,
                actorIsPerson: userId === ctx.userId,
                days: days.map((d) => ({ day: d.day, existed: byDay.has(d.day), minutesBefore: byDay.get(d.day)?.minutes ?? null, minutesAfter: d.minutes })),
            },
        });
        ringTimeOffChanged(db, ctx, userId, 'set', dates);
        // As now stored, under the person's lock: whoever wrote a type may read it.
        return {
            userId,
            days: days.map((d) => ({ userId, day: d.day, minutes: d.minutes, version: (byDay.get(d.day)?.version ?? 0) + 1, updatedByUserId: ctx.userId, type: d.type })),
            removed: [],
        };
    });
}

/** Remove dates of time off for good (one batch, all or nothing). */
export async function removeTimeOffDays(ctx: RequestContext, input: RemoveTimeOffDaysInput): Promise<TimeOffWriteResult> {
    const userId = input.userId ?? ctx.userId;
    await assertCanWriteTimeOff(ctx, userId);
    assertDistinct(input.days);
    return runInPmContext(ctx, async (db) => {
        const { existing, byDay } = await lockDates(db, ctx, userId, input.days);
        const moved = input.days.filter((d) => d.version !== byDay.get(d.day)?.version).map((d) => d.day);
        if (moved.length > 0) throw versionConflict(moved.sort(), existing);
        for (const row of existing) {
            // guardrail-allow: n+1 — at most 366 dates of one person, each a versioned delete under the person's lock.
            const count = await TimeOffRepository.deleteDay(db, ctx, row.id, row.version);
            if (count !== 1) throw versionConflict([dateKeyOf(row.day)], existing);
        }
        const removed = existing.map((r) => dateKeyOf(r.day));
        await logEvent(db, ctx, {
            action: 'TIME_OFF_REMOVED',
            entityType: 'TimeOff',
            entityId: userId,
            details: `Time off removed on ${removed.length} date${removed.length === 1 ? '' : 's'}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'TimeOff', operation: 'deleted' },
            // Dates and hours, NEVER a type (decision 287).
            metadata: { userId, actorIsPerson: userId === ctx.userId, days: existing.map((r) => ({ day: dateKeyOf(r.day), minutes: r.minutes })) },
        });
        ringTimeOffChanged(db, ctx, userId, 'removed', removed);
        return { userId, days: [], removed };
    });
}
