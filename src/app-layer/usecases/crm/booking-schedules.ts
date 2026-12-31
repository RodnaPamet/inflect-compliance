/**
 * CRM's booking schedules (Inflect Business P08.3b): what a host offers
 * customers, read from one team calendar.
 *
 * A schedule names a HOST, the calendar connection that holds the host's
 * busy times, an IANA zone, weekly working hours in it, closed days, the
 * meeting's length, the start grid, buffers either side, the notice a
 * booking needs, how far ahead it may be, and how long a hold waits for the
 * customer. The host must be an ACTIVE member who can read CRM and one of
 * the members the calendar connection names, both when the schedule is
 * written and whenever it offers a time. The host and the calendar are
 * fixed: another host is another schedule.
 *
 * A schedule is a manager's to write (a person holding `crm.team_manage`,
 * the same as the calendar connection itself) and every CRM reader's to
 * read. Changing it moves no booking: a booking keeps the times and buffers
 * it was made with. PAUSED and RETIRED offer no time and take no new hold or
 * move; a booking already made is still confirmed, cancelled and closed.
 * RETIRED is final.
 *
 * A slot is offered only from FRESH busy times (P08.3a): a stale calendar
 * offers nothing and asks for a synchronisation, and a calendar that cannot
 * be read offers nothing until a manager acts. What the host has already
 * booked, on any schedule, is taken too; the database's exclusion over the
 * host's blocked ranges is what finally holds it.
 */
import type { CrmBookingScheduleStatus, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { permissionsForMembership } from '@/lib/permissions';
import { singleLineText } from '@/lib/crm/invoice-reference';
import { canonicalTimeZone, endOfLocalDay, parseLocalDate, startOfLocalDay } from '@/lib/tasks/deadline';
import {
    BOOKING_SLOT_LISTING_DAYS_MAX,
    nextLocalDay,
    offeredSlots,
    parseClosedDates,
    parseWeeklyHours,
    scheduleLocalDate,
    type BookingRules,
    type BookingSlot,
    type BookingWindow,
    type TakenInterval,
} from '@/lib/crm/booking-slots';
import { assertSeatsInTx, seatedOf } from '@/lib/server/module-seat-people';
import { readCalendarBusyInTx, type CrmCalendarFreshness } from './calendar-sync';
import { assertCrm, assertCrmChannelManager, isCrmChannelManager, isRecordId } from './policy';
import { staleVersion } from './records';

/** The most schedules a workspace keeps that are not retired. */
export const CRM_BOOKING_SCHEDULES_MAX = 50;
export const CRM_BOOKING_SCHEDULE_LABEL_MAX = 80;
/** Bookings that take their host's time, as the database's exclusion counts them. */
export const CRM_BOOKING_TAKING_STATUSES = ['HELD', 'CONFIRMED', 'ATTENDED', 'NO_SHOW'] as const;
/** The most bookings of one host one listing of slots reads. */
export const CRM_BOOKING_TAKEN_READ_MAX = 5000;
const DAY_MS = 86_400_000;

/** The numbers a schedule holds, each with its bounds (the table's CHECK holds the same). */
export const CRM_BOOKING_SCHEDULE_NUMBERS = {
    durationMinutes: { min: 5, max: 480, step: 5 },
    slotStepMinutes: { min: 5, max: 240, step: 5 },
    bufferBeforeMinutes: { min: 0, max: 240, step: 1 },
    bufferAfterMinutes: { min: 0, max: 240, step: 1 },
    minimumNoticeMinutes: { min: 0, max: 43_200, step: 1 },
    horizonDays: { min: 1, max: 90, step: 1 },
    holdMinutes: { min: 15, max: 10_080, step: 1 },
} as const;
type ScheduleNumber = keyof typeof CRM_BOOKING_SCHEDULE_NUMBERS;
const NUMBER_FIELDS = Object.keys(CRM_BOOKING_SCHEDULE_NUMBERS) as ScheduleNumber[];

export const CRM_BOOKING_SCHEDULE_STATUSES = ['ACTIVE', 'PAUSED', 'RETIRED'] as const satisfies readonly CrmBookingScheduleStatus[];

export const bookingScheduleSelect = {
    id: true,
    scheduleLabel: true,
    hostUserId: true,
    connectionId: true,
    timeZone: true,
    durationMinutes: true,
    slotStepMinutes: true,
    bufferBeforeMinutes: true,
    bufferAfterMinutes: true,
    minimumNoticeMinutes: true,
    horizonDays: true,
    holdMinutes: true,
    weeklyHours: true,
    closedDates: true,
    status: true,
    version: true,
    createdByUserId: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.CrmBookingScheduleSelect;

export type CrmBookingScheduleRow = Prisma.CrmBookingScheduleGetPayload<{ select: typeof bookingScheduleSelect }>;

export interface CrmBookingScheduleView {
    id: string;
    scheduleLabel: string;
    hostUserId: string;
    connectionId: string;
    timeZone: string;
    durationMinutes: number;
    slotStepMinutes: number;
    bufferBeforeMinutes: number;
    bufferAfterMinutes: number;
    minimumNoticeMinutes: number;
    horizonDays: number;
    holdMinutes: number;
    weeklyHours: BookingWindow[];
    closedDates: string[];
    status: CrmBookingScheduleStatus;
    version: number;
    createdByUserId: string;
    createdAt: string;
    updatedAt: string;
    can: { manage: boolean };
}

/** A schedule's rules as the slot module reads them. Stored hours that no longer parse offer nothing. */
export function bookingRulesOf(row: CrmBookingScheduleRow): BookingRules {
    return {
        timeZone: row.timeZone,
        durationMinutes: row.durationMinutes,
        slotStepMinutes: row.slotStepMinutes,
        bufferBeforeMinutes: row.bufferBeforeMinutes,
        bufferAfterMinutes: row.bufferAfterMinutes,
        minimumNoticeMinutes: row.minimumNoticeMinutes,
        horizonDays: row.horizonDays,
        weeklyHours: parseWeeklyHours(row.weeklyHours) ?? [],
        closedDates: parseClosedDates(row.closedDates) ?? [],
    };
}

function viewOf(ctx: RequestContext, row: CrmBookingScheduleRow): CrmBookingScheduleView {
    const rules = bookingRulesOf(row);
    return {
        id: row.id,
        scheduleLabel: row.scheduleLabel,
        hostUserId: row.hostUserId,
        connectionId: row.connectionId,
        timeZone: row.timeZone,
        durationMinutes: row.durationMinutes,
        slotStepMinutes: row.slotStepMinutes,
        bufferBeforeMinutes: row.bufferBeforeMinutes,
        bufferAfterMinutes: row.bufferAfterMinutes,
        minimumNoticeMinutes: row.minimumNoticeMinutes,
        horizonDays: row.horizonDays,
        holdMinutes: row.holdMinutes,
        weeklyHours: [...rules.weeklyHours],
        closedDates: [...rules.closedDates],
        status: row.status,
        version: row.version,
        createdByUserId: row.createdByUserId,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        can: { manage: isCrmChannelManager(ctx) && row.status !== 'RETIRED' },
    };
}

function scheduleNotFound() {
    return notFound('This booking schedule does not exist.', { reason: 'CRM_BOOKING_SCHEDULE_NOT_FOUND' });
}

export async function readBookingScheduleInTx(db: PrismaTx, ctx: RequestContext, scheduleId: string): Promise<CrmBookingScheduleRow | null> {
    if (!isRecordId(scheduleId)) return null;
    return db.crmBookingSchedule.findFirst({ where: { id: scheduleId, tenantId: ctx.tenantId }, select: bookingScheduleSelect });
}

// ─── Fields ──────────────────────────────────────────────────────────────

function labelField(value: unknown): string {
    const label = typeof value === 'string' ? singleLineText(value) : null;
    if (!label || label.length > CRM_BOOKING_SCHEDULE_LABEL_MAX) {
        throw badRequest('Name the schedule in 1 to 80 characters.', { reason: 'CRM_BOOKING_SCHEDULE_LABEL_INVALID', field: 'scheduleLabel' });
    }
    return label;
}

function timeZoneField(value: unknown): string {
    const zone = canonicalTimeZone(value);
    if (!zone) throw badRequest('Use a time zone such as Europe/Sofia.', { reason: 'CRM_BOOKING_SCHEDULE_ZONE_INVALID', field: 'timeZone' });
    return zone;
}

function numberField(field: ScheduleNumber, value: unknown): number {
    const bounds = CRM_BOOKING_SCHEDULE_NUMBERS[field];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < bounds.min || value > bounds.max || value % bounds.step !== 0) {
        throw badRequest('This schedule setting is out of range.', {
            reason: 'CRM_BOOKING_SCHEDULE_NUMBER_INVALID',
            field,
            min: bounds.min,
            max: bounds.max,
            step: bounds.step,
        });
    }
    return value;
}

function weeklyHoursField(value: unknown): BookingWindow[] {
    const hours = parseWeeklyHours(value);
    if (!hours) {
        throw badRequest('List the working hours as 1 to 21 windows on the five-minute grid, none overlapping on one day.', {
            reason: 'CRM_BOOKING_SCHEDULE_HOURS_INVALID',
            field: 'weeklyHours',
        });
    }
    return hours;
}

function closedDatesField(value: unknown): string[] {
    const dates = parseClosedDates(value);
    if (!dates) {
        throw badRequest('List at most 366 closed days as YYYY-MM-DD, each once.', {
            reason: 'CRM_BOOKING_SCHEDULE_CLOSED_DATES_INVALID',
            field: 'closedDates',
        });
    }
    return dates;
}

/**
 * Whether a host may host now: an ACTIVE member who can read CRM and has a
 * seat in it, named on a calendar connection of this workspace that is not
 * revoked.
 */
export async function hostMayHostInTx(
    db: PrismaTx,
    ctx: RequestContext,
    hostUserId: string,
    connectionId: string,
): Promise<boolean> {
    const connection = await db.crmChannelConnection.findFirst({
        where: { id: connectionId, tenantId: ctx.tenantId, kind: 'CALENDAR', revokedAt: null },
        select: { assigneeUserIds: true },
    });
    if (!connection?.assigneeUserIds.includes(hostUserId)) return false;
    return !(await hostsAwayInTx(db, ctx.tenantId, [hostUserId])).has(hostUserId);
}

/** Of these hosts, those who can no longer open CRM: no ACTIVE member, without the right to read it, or without a seat in it. */
export async function hostsAwayInTx(db: PrismaTx, tenantId: string, hostUserIds: readonly string[]): Promise<Set<string>> {
    const ids = [...new Set(hostUserIds)];
    if (ids.length === 0) return new Set();
    const members = await db.tenantMembership.findMany({
        where: { tenantId, userId: { in: ids }, status: 'ACTIVE' },
        select: { userId: true, role: true, restrictedAccess: true, customRole: { select: { permissionsJson: true, baseRole: true } } },
        take: ids.length,
    });
    const readers = members.filter((m) => permissionsForMembership(m).crm.view).map((m) => m.userId);
    const here = new Set(await seatedOf(db, tenantId, 'CRM', readers));
    return new Set(ids.filter((id) => !here.has(id)));
}

// ─── Reads ───────────────────────────────────────────────────────────────

export interface CrmBookingScheduleListQuery {
    /** Paused and retired schedules too; a manager's only. */
    includeInactive?: boolean;
}

/** The workspace's booking schedules: the active ones for every CRM reader, all of them for a manager who asks. */
export async function listCrmBookingSchedules(
    ctx: RequestContext,
    query: CrmBookingScheduleListQuery = {},
): Promise<{ items: CrmBookingScheduleView[] }> {
    await assertCrm(ctx, 'view', 'CrmBookingSchedule');
    const all = query.includeInactive === true && isCrmChannelManager(ctx);
    const rows = await runInTenantContext(ctx, (db) =>
        db.crmBookingSchedule.findMany({
            where: { tenantId: ctx.tenantId, ...(all ? {} : { status: 'ACTIVE' as const }) },
            orderBy: [{ status: 'asc' }, { createdAt: 'asc' }],
            select: bookingScheduleSelect,
            take: CRM_BOOKING_SCHEDULES_MAX * 4,
        }),
    );
    return { items: rows.map((r) => viewOf(ctx, r)) };
}

export async function getCrmBookingSchedule(ctx: RequestContext, scheduleId: string): Promise<CrmBookingScheduleView> {
    await assertCrm(ctx, 'view', 'CrmBookingSchedule', isRecordId(scheduleId) ? scheduleId : '-');
    const row = await runInTenantContext(ctx, (db) => readBookingScheduleInTx(db, ctx, scheduleId));
    if (!row || (row.status !== 'ACTIVE' && !isCrmChannelManager(ctx))) throw scheduleNotFound();
    return viewOf(ctx, row);
}

// ─── Writes ──────────────────────────────────────────────────────────────

export interface CrmBookingScheduleCreateInput {
    scheduleLabel: string;
    hostUserId: string;
    connectionId: string;
    timeZone: string;
    durationMinutes: number;
    slotStepMinutes: number;
    bufferBeforeMinutes?: number;
    bufferAfterMinutes?: number;
    minimumNoticeMinutes?: number;
    horizonDays: number;
    holdMinutes: number;
    weeklyHours: unknown;
    closedDates?: unknown;
}

/** A manager adds a schedule for a host on one of the host's calendars. */
export async function createCrmBookingSchedule(ctx: RequestContext, input: CrmBookingScheduleCreateInput): Promise<CrmBookingScheduleView> {
    await assertCrmChannelManager(ctx);
    const data = {
        scheduleLabel: labelField(input.scheduleLabel),
        timeZone: timeZoneField(input.timeZone),
        durationMinutes: numberField('durationMinutes', input.durationMinutes),
        slotStepMinutes: numberField('slotStepMinutes', input.slotStepMinutes),
        bufferBeforeMinutes: numberField('bufferBeforeMinutes', input.bufferBeforeMinutes ?? 0),
        bufferAfterMinutes: numberField('bufferAfterMinutes', input.bufferAfterMinutes ?? 0),
        minimumNoticeMinutes: numberField('minimumNoticeMinutes', input.minimumNoticeMinutes ?? 0),
        horizonDays: numberField('horizonDays', input.horizonDays),
        holdMinutes: numberField('holdMinutes', input.holdMinutes),
        weeklyHours: weeklyHoursField(input.weeklyHours) as unknown as Prisma.InputJsonValue,
        closedDates: closedDatesField(input.closedDates ?? []) as unknown as Prisma.InputJsonValue,
    };
    if (!isRecordId(input.hostUserId)) {
        throw badRequest('Choose a member who is active here, can read CRM and is named on the calendar.', {
            reason: 'CRM_BOOKING_HOST_NOT_ELIGIBLE',
            field: 'hostUserId',
        });
    }
    if (!isRecordId(input.connectionId)) {
        throw badRequest('Choose a calendar connection that is not revoked.', { reason: 'CRM_BOOKING_CALENDAR_INVALID', field: 'connectionId' });
    }
    return runInTenantContext(ctx, async (db) => {
        const connection = await db.crmChannelConnection.findFirst({
            where: { id: input.connectionId, tenantId: ctx.tenantId, kind: 'CALENDAR', revokedAt: null },
            select: { id: true },
        });
        if (!connection) {
            throw badRequest('Choose a calendar connection that is not revoked.', { reason: 'CRM_BOOKING_CALENDAR_INVALID', field: 'connectionId' });
        }
        if (!(await hostMayHostInTx(db, ctx, input.hostUserId, input.connectionId))) {
            const notEligible = badRequest('Choose a member who is active here, can read CRM and is named on the calendar.', {
                reason: 'CRM_BOOKING_HOST_NOT_ELIGIBLE',
                field: 'hostUserId',
            });
            await assertSeatsInTx(db, ctx, 'CRM', [input.hostUserId], notEligible);
            throw notEligible;
        }
        const live = await db.crmBookingSchedule.count({ where: { tenantId: ctx.tenantId, status: { not: 'RETIRED' } } });
        if (live >= CRM_BOOKING_SCHEDULES_MAX) {
            throw new ConflictError('A workspace keeps at most 50 booking schedules.', {
                reason: 'CRM_BOOKING_SCHEDULES_TOO_MANY',
                max: CRM_BOOKING_SCHEDULES_MAX,
            });
        }
        const row = await db.crmBookingSchedule.create({
            data: {
                tenantId: ctx.tenantId,
                hostUserId: input.hostUserId,
                connectionId: input.connectionId,
                createdByUserId: ctx.userId,
                ...data,
            },
            select: bookingScheduleSelect,
        });
        await logEvent(db, ctx, {
            action: 'CRM_BOOKING_SCHEDULE_CREATED',
            entityType: 'CrmBookingSchedule',
            entityId: row.id,
            details: 'Booking schedule created',
            detailsJson: {
                category: 'custom',
                event: 'crm_booking_schedule_created',
                connectionId: row.connectionId,
                targetUserId: row.hostUserId,
                timeZone: row.timeZone,
            },
        });
        return viewOf(ctx, row);
    });
}

export interface CrmBookingScheduleUpdateInput {
    expectedVersion: number;
    scheduleLabel?: string;
    timeZone?: string;
    durationMinutes?: number;
    slotStepMinutes?: number;
    bufferBeforeMinutes?: number;
    bufferAfterMinutes?: number;
    minimumNoticeMinutes?: number;
    horizonDays?: number;
    holdMinutes?: number;
    weeklyHours?: unknown;
    closedDates?: unknown;
    status?: CrmBookingScheduleStatus;
}

/** A manager changes a schedule, naming the version read. No booking moves. Retired is final. */
export async function updateCrmBookingSchedule(
    ctx: RequestContext,
    scheduleId: string,
    input: CrmBookingScheduleUpdateInput,
): Promise<CrmBookingScheduleView> {
    await assertCrmChannelManager(ctx, isRecordId(scheduleId) ? scheduleId : '-');
    const data: Prisma.CrmBookingScheduleUpdateManyMutationInput = {};
    const changed: string[] = [];
    if (input.scheduleLabel !== undefined) {
        data.scheduleLabel = labelField(input.scheduleLabel);
        changed.push('scheduleLabel');
    }
    if (input.timeZone !== undefined) {
        data.timeZone = timeZoneField(input.timeZone);
        changed.push('timeZone');
    }
    for (const field of NUMBER_FIELDS) {
        const value = input[field];
        if (value !== undefined) {
            data[field] = numberField(field, value);
            changed.push(field);
        }
    }
    if (input.weeklyHours !== undefined) {
        data.weeklyHours = weeklyHoursField(input.weeklyHours) as unknown as Prisma.InputJsonValue;
        changed.push('weeklyHours');
    }
    if (input.closedDates !== undefined) {
        data.closedDates = closedDatesField(input.closedDates) as unknown as Prisma.InputJsonValue;
        changed.push('closedDates');
    }
    if (input.status !== undefined) {
        if (!(CRM_BOOKING_SCHEDULE_STATUSES as readonly string[]).includes(input.status)) {
            throw badRequest('This schedule setting is out of range.', { reason: 'CRM_BOOKING_SCHEDULE_STATUS_INVALID', field: 'status' });
        }
        data.status = input.status;
        changed.push('status');
    }
    return runInTenantContext(ctx, async (db) => {
        const before = await readBookingScheduleInTx(db, ctx, scheduleId);
        if (!before) throw scheduleNotFound();
        if (before.status === 'RETIRED') {
            throw new ConflictError('A retired schedule cannot be changed.', { reason: 'CRM_BOOKING_SCHEDULE_RETIRED' });
        }
        if (before.version !== input.expectedVersion) throw staleVersion('CrmBookingSchedule', before.version);
        const effective = changed.filter((f) => {
            const key = f as keyof CrmBookingScheduleRow;
            return JSON.stringify(before[key]) !== JSON.stringify((data as Record<string, unknown>)[f]);
        });
        if (effective.length === 0) return viewOf(ctx, before);
        if (data.status === 'ACTIVE' && before.status !== 'ACTIVE') {
            if (!(await hostMayHostInTx(db, ctx, before.hostUserId, before.connectionId))) {
                const unavailable = new ConflictError('The host can no longer host on this calendar.', { reason: 'CRM_BOOKING_HOST_UNAVAILABLE' });
                await assertSeatsInTx(db, ctx, 'CRM', [before.hostUserId], unavailable);
                throw unavailable;
            }
        }
        const moved = await db.crmBookingSchedule.updateMany({
            where: { id: before.id, tenantId: ctx.tenantId, version: before.version },
            data: { ...data, version: { increment: 1 } },
        });
        if (moved.count !== 1) {
            const now = await readBookingScheduleInTx(db, ctx, scheduleId);
            throw staleVersion('CrmBookingSchedule', now?.version ?? before.version);
        }
        const after = (await readBookingScheduleInTx(db, ctx, scheduleId))!;
        await logEvent(db, ctx, {
            action: 'CRM_BOOKING_SCHEDULE_UPDATED',
            entityType: 'CrmBookingSchedule',
            entityId: after.id,
            details: 'Booking schedule changed',
            detailsJson: {
                category: 'custom',
                event: 'crm_booking_schedule_updated',
                changedFields: effective,
                fromStatus: before.status,
                toStatus: after.status,
            },
        });
        return viewOf(ctx, after);
    });
}

// ─── Slots ───────────────────────────────────────────────────────────────

/** Why a listing offers nothing, or OPEN. */
export type CrmBookingSlotState = 'OPEN' | 'SCHEDULE_PAUSED' | 'SCHEDULE_RETIRED' | 'HOST_UNAVAILABLE' | 'CALENDAR_NOT_FRESH' | 'TOO_MANY_BOOKINGS';

export interface CrmBookingSlotListing {
    state: CrmBookingSlotState;
    freshness: CrmCalendarFreshness | null;
    refreshRequested: boolean;
    fromDate: string;
    days: number;
    slots: BookingSlot[];
}

/** The blocked ranges of a host's bookings that take time within a range; null past the read cap. */
export async function hostTakenInTx(
    db: PrismaTx,
    ctx: RequestContext,
    hostUserId: string,
    range: { from: Date; to: Date },
    now: Date,
    excludeBookingId: string | null,
): Promise<TakenInterval[] | null> {
    const rows = await db.crmBooking.findMany({
        where: {
            tenantId: ctx.tenantId,
            hostUserId,
            status: { in: [...CRM_BOOKING_TAKING_STATUSES] },
            blockedFrom: { lt: range.to },
            blockedUntil: { gt: range.from },
            // A lapsed hold no longer takes its time; the next hold stamps it.
            NOT: [{ status: 'HELD', holdExpiresAt: { lte: now } }, ...(excludeBookingId ? [{ id: excludeBookingId }] : [])],
        },
        select: { blockedFrom: true, blockedUntil: true },
        orderBy: { blockedFrom: 'asc' },
        take: CRM_BOOKING_TAKEN_READ_MAX + 1,
    });
    if (rows.length > CRM_BOOKING_TAKEN_READ_MAX) return null;
    return rows.map((r) => ({ from: r.blockedFrom, to: r.blockedUntil }));
}

/** A listing's first day and length, checked. */
export function slotRangeField(input: { fromDate?: unknown; days?: unknown }, rules: Pick<BookingRules, 'timeZone'>, now: Date): { fromDate: string; days: number } {
    const fromDate = input.fromDate === undefined ? scheduleLocalDate(rules, now) : input.fromDate;
    if (typeof fromDate !== 'string' || parseLocalDate(fromDate) === null) {
        throw badRequest('Ask for slots from a day written YYYY-MM-DD, over 1 to 14 days.', { reason: 'CRM_BOOKING_SLOT_RANGE_INVALID', field: 'fromDate' });
    }
    const days = input.days === undefined ? 7 : input.days;
    if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > BOOKING_SLOT_LISTING_DAYS_MAX) {
        throw badRequest('Ask for slots from a day written YYYY-MM-DD, over 1 to 14 days.', { reason: 'CRM_BOOKING_SLOT_RANGE_INVALID', field: 'days' });
    }
    return { fromDate, days };
}

/**
 * The slots a schedule offers over a range of its local days, as described
 * above: nothing while it is paused or retired, its host cannot host, its
 * calendar is not fresh, or its host has more bookings than one read takes.
 * `excludeBookingId` leaves one booking's own time free (a move).
 */
export async function scheduleSlotsInTx(
    db: PrismaTx,
    ctx: RequestContext,
    schedule: CrmBookingScheduleRow,
    range: { fromDate: string; days: number },
    now: Date,
    options: { excludeBookingId: string | null; refreshIfStale: boolean },
): Promise<CrmBookingSlotListing> {
    const base = { fromDate: range.fromDate, days: range.days, slots: [] as BookingSlot[] };
    if (schedule.status === 'PAUSED') return { ...base, state: 'SCHEDULE_PAUSED', freshness: null, refreshRequested: false };
    if (schedule.status === 'RETIRED') return { ...base, state: 'SCHEDULE_RETIRED', freshness: null, refreshRequested: false };
    if (!(await hostMayHostInTx(db, ctx, schedule.hostUserId, schedule.connectionId))) {
        return { ...base, state: 'HOST_UNAVAILABLE', freshness: null, refreshRequested: false };
    }
    let lastDay = range.fromDate;
    for (let i = 1; i < range.days; i++) lastDay = nextLocalDay(lastDay);
    // A day either side covers every buffer and every meeting that runs past midnight.
    const window = {
        from: new Date(startOfLocalDay(range.fromDate, schedule.timeZone).getTime() - DAY_MS),
        to: new Date(endOfLocalDay(lastDay, schedule.timeZone).getTime() + DAY_MS),
    };
    const busy = await readCalendarBusyInTx(db, ctx, schedule.connectionId, window, { refreshIfStale: options.refreshIfStale });
    if (!busy || busy.freshness.state !== 'FRESH') {
        return { ...base, state: 'CALENDAR_NOT_FRESH', freshness: busy?.freshness ?? null, refreshRequested: busy?.refreshRequested ?? false };
    }
    const booked = await hostTakenInTx(db, ctx, schedule.hostUserId, window, now, options.excludeBookingId);
    if (!booked) return { ...base, state: 'TOO_MANY_BOOKINGS', freshness: busy.freshness, refreshRequested: false };
    const taken: TakenInterval[] = [...busy.intervals.map((b) => ({ from: b.startsAt, to: b.endsAt })), ...booked];
    return {
        ...base,
        state: 'OPEN',
        freshness: busy.freshness,
        refreshRequested: false,
        slots: offeredSlots(bookingRulesOf(schedule), range, now, taken),
    };
}

export interface CrmBookingSlotJson {
    startsAt: string;
    endsAt: string;
    localDate: string;
    localTime: string;
}

export function slotJson(slot: BookingSlot): CrmBookingSlotJson {
    return { startsAt: slot.startsAt.toISOString(), endsAt: slot.endsAt.toISOString(), localDate: slot.localDate, localTime: slot.localTime };
}

/** The slots an active schedule offers a seller over a range of its local days. */
export async function listCrmBookingSlots(
    ctx: RequestContext,
    scheduleId: string,
    query: { fromDate?: string; days?: number },
): Promise<Omit<CrmBookingSlotListing, 'slots'> & { scheduleId: string; timeZone: string; slots: CrmBookingSlotJson[] }> {
    await assertCrm(ctx, 'view', 'CrmBookingSchedule', isRecordId(scheduleId) ? scheduleId : '-');
    return runInTenantContext(ctx, async (db) => {
        const schedule = await readBookingScheduleInTx(db, ctx, scheduleId);
        if (!schedule || (schedule.status !== 'ACTIVE' && !isCrmChannelManager(ctx))) throw scheduleNotFound();
        const now = new Date();
        const range = slotRangeField(query, schedule, now);
        const listing = await scheduleSlotsInTx(db, ctx, schedule, range, now, { excludeBookingId: null, refreshIfStale: true });
        return { ...listing, scheduleId: schedule.id, timeZone: schedule.timeZone, slots: listing.slots.map(slotJson) };
    });
}
