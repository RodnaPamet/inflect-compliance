/**
 * Planned and worked time (Inflect Business P22.3).
 *
 * A shift is recorded once and never changed: a mistake is voided and
 * recorded again. HR records it (`erp_hr.manage`), somebody other than the
 * employee approves it (`erp_hr.approve`), and a month already approved for
 * payroll refuses both until it is reopened. A planned shift that is over is
 * confirmed as worked, at its planned times or corrected ones: that records a
 * worked shift naming the plan, which somebody other than the person who
 * confirmed it approves. Every write takes the employer's time lock first, so
 * a shift never slips in beside an approval.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, isAppError, notFound } from '@/lib/errors/types';
import { addCalendarDays, type CalendarDay } from '@/lib/working-days';
import { dateAsDay, dayAsDate, periodOfDay } from '@/lib/erp/books';
import { localInstant, overtimeOf, plannedShift, workedMinutes, type ShiftTimes } from '@/lib/erp/hr/attendance';
import { eachDay, isScheduledDay, versionInForce, type ContractTerms } from '@/lib/erp/hr/contracts';
import type { HrPage, ShiftKind, ShiftStatus, ShiftView } from '@/lib/erp/hr/wire';
import { assertErpCommandId, erpFingerprint, erpPageSize, erpStaleVersion, isErpRecordId, recordErpDenial } from '../policy';
import { assertNotOwnRecord, ownEmployeeIdsInTx } from './own';
import { assertErpHr, holdsHrKey, openEmploymentWhere } from './policy';
import { actorId, asHrRefusal, employeeNamesInTx, lockTimeMonthsInTx, pageGone, requireDay } from './records';
import { readTimeEmploymentsInTx, type TimeEmployment } from './time-employments';
import { escapeLike } from '@/lib/db/like-text';

/** The longest span one planning command covers. */
export const PLAN_DAYS_MAX = 62;
/** Far more shifts than one person has in a planning span or a day. */
const ONE_PERSON_SHIFTS_MAX = 500;
const DAY_MS = 86_400_000;

const shiftSelect = {
    id: true, employmentId: true, shiftKind: true, shiftStatus: true, workedOn: true, startsAt: true, endsAt: true,
    breakMinutes: true, overtimeMinutes: true, recordedByUserId: true, plannedShiftId: true, version: true,
    employment: { select: { bookId: true, employmentNumber: true, employeeId: true, timeZone: true, accountUserId: true } },
} satisfies Prisma.ErpShiftSelect;
type ShiftRow = Prisma.ErpShiftGetPayload<{ select: typeof shiftSelect }>;

/** What one shift of a request came to. `code` says why it was refused. */
export interface ShiftOutcome<Done extends string> {
    readonly shiftId: string;
    readonly outcome: Done | 'UNCHANGED' | 'REFUSED';
    readonly code: string | null;
}
export type ShiftApprovalOutcome = ShiftOutcome<'APPROVED'>;
export type ShiftConfirmationOutcome = ShiftOutcome<'CONFIRMED'>;

const monthKey = (bookId: string, day: string) => `${bookId}:${periodOfDay(day)}`;

/** The months of these books approved now, as `bookId:YYYY-MM`. */
async function approvedMonthsInTx(
    db: PrismaTx, tenantId: string, days: ReadonlyArray<{ bookId: string; day: string }>,
): Promise<Set<string>> {
    if (days.length === 0) return new Set();
    const books = [...new Set(days.map((d) => d.bookId))];
    const periods = [...new Set(days.map((d) => periodOfDay(d.day)))];
    const rows = await db.erpTimeMonthApproval.findMany({
        where: { tenantId, bookId: { in: books }, periodCode: { in: periods }, approvalStatus: 'APPROVED' },
        select: { bookId: true, periodCode: true },
        take: books.length * periods.length,
    });
    return new Set(rows.map((r) => `${r.bookId}:${r.periodCode}`));
}

async function shiftViewsInTx(db: PrismaTx, ctx: RequestContext, rows: readonly ShiftRow[]): Promise<ShiftView[]> {
    const names = await employeeNamesInTx(db, ctx.tenantId, rows.map((r) => r.employment.employeeId));
    const closed = await approvedMonthsInTx(
        db, ctx.tenantId, rows.map((r) => ({ bookId: r.employment.bookId, day: dateAsDay(r.workedOn) })),
    );
    const now = new Date();
    const own = await ownEmployeeIdsInTx(db, ctx);
    const manage = holdsHrKey(ctx, 'manage');
    const plans = manage ? rows.filter((r) => r.shiftKind === 'PLANNED' && confirmRefusal(r, own, now) === null) : [];
    const worked = await workedNearInTx(db, ctx.tenantId, plans);
    return rows.map((r) => {
        const e = r.employment;
        const workedOn = dateAsDay(r.workedOn);
        const open = !closed.has(monthKey(e.bookId, workedOn));
        const mine = own.has(e.employeeId);
        return {
            id: r.id, employmentId: r.employmentId, employmentNumber: e.employmentNumber,
            employeeName: names.get(e.employeeId) ?? null, shiftKind: r.shiftKind, shiftStatus: r.shiftStatus, workedOn,
            startsAt: r.startsAt.toISOString(), endsAt: r.endsAt.toISOString(), timeZone: e.timeZone,
            breakMinutes: r.breakMinutes, overtimeMinutes: r.overtimeMinutes, version: r.version,
            can: {
                approve: open && holdsHrKey(ctx, 'approve') && approvalRefusal(r, ctx.userId, own, now) === null,
                void: open && manage && !mine && r.shiftStatus !== 'VOIDED',
                confirm: open && plans.includes(r) && !worked.some((w) => w.employmentId === r.employmentId && (w.plannedShiftId === r.id || overlaps(w, r))),
            },
        };
    });
}

/** Why a shift cannot be approved by this person now; the month is asked apart. */
function approvalRefusal(r: ShiftRow, userId: string | null | undefined, own: ReadonlySet<string>, now: Date): string | null {
    if (r.shiftKind !== 'WORKED') return 'ERP_HR_SHIFT_NOT_WORKED';
    if (r.shiftStatus !== 'RECORDED') return 'ERP_HR_SHIFT_NOT_WAITING';
    if (own.has(r.employment.employeeId)) return 'ERP_HR_SHIFT_OWN';
    // Confirming a plan types nothing, so a second person looks at it.
    if (r.plannedShiftId !== null && r.recordedByUserId === userId) return 'ERP_HR_SELF_APPROVAL';
    if (r.endsAt.getTime() > now.getTime()) return 'ERP_HR_SHIFT_NOT_OVER';
    return null;
}

/** Why this person cannot confirm a shift as worked now; the month, the contract and other time are asked apart. */
function confirmRefusal(r: ShiftRow, own: ReadonlySet<string>, now: Date): string | null {
    if (r.shiftKind !== 'PLANNED' || r.shiftStatus !== 'RECORDED') return 'ERP_HR_SHIFT_NOT_PLANNED';
    if (own.has(r.employment.employeeId)) return 'ERP_HR_OWN_RECORD';
    if (r.endsAt.getTime() > now.getTime()) return 'ERP_HR_SHIFT_NOT_OVER';
    return null;
}

/** The worked shifts that still count on or beside the days of these ones. */
async function workedNearInTx(db: PrismaTx, tenantId: string, rows: readonly ShiftRow[]) {
    if (rows.length === 0) return [];
    return db.erpShift.findMany({
        where: {
            tenantId, shiftKind: 'WORKED', shiftStatus: { not: 'VOIDED' },
            OR: rows.map((r) => ({
                employmentId: r.employmentId,
                workedOn: { gte: dayAsDate(addCalendarDays(dateAsDay(r.workedOn), -1)), lte: dayAsDate(addCalendarDays(dateAsDay(r.workedOn), 1)) },
            })),
        },
        select: { employmentId: true, plannedShiftId: true, workedOn: true, startsAt: true, endsAt: true, breakMinutes: true, overtimeMinutes: true },
        take: rows.length * ONE_PERSON_SHIFTS_MAX,
    });
}

export interface ShiftListQuery {
    from?: string;
    to?: string;
    employmentId?: string;
    kind?: ShiftKind;
    status?: ShiftStatus;
    cursor?: string;
    limit?: number;
}

/** Shifts, the latest day first. */
export async function listShifts(ctx: RequestContext, query: ShiftListQuery = {}): Promise<HrPage<ShiftView>> {
    await assertErpHr(ctx, 'view', 'ErpShift');
    const from = query.from === undefined ? null : requireDay(query.from, 'from');
    const to = query.to === undefined ? null : requireDay(query.to, 'to');
    const take = erpPageSize(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const after = isErpRecordId(query.cursor)
            ? await db.erpShift.findFirst({
                  where: { id: query.cursor, tenantId: ctx.tenantId, employment: openEmploymentWhere(ctx) },
                  select: { id: true, workedOn: true, startsAt: true },
              })
            : null;
        if (query.cursor !== undefined && !after) throw pageGone();
        const rows = await db.erpShift.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...(after
                    ? {
                          OR: [
                              { workedOn: { lt: after.workedOn } },
                              { workedOn: after.workedOn, startsAt: { lt: after.startsAt } },
                              { workedOn: after.workedOn, startsAt: after.startsAt, id: { lt: after.id } },
                          ],
                      }
                    : {}),
                employment: openEmploymentWhere(ctx),
                ...(query.employmentId ? { employmentId: query.employmentId } : {}),
                ...(query.kind ? { shiftKind: query.kind } : {}),
                ...(query.status ? { shiftStatus: query.status } : {}),
                ...(from || to
                    ? { workedOn: { ...(from ? { gte: dayAsDate(from) } : {}), ...(to ? { lte: dayAsDate(to) } : {}) } }
                    : {}),
            },
            orderBy: [{ workedOn: 'desc' }, { startsAt: 'desc' }, { id: 'desc' }],
            take: take + 1,
            select: shiftSelect,
        });
        const page = rows.slice(0, take);
        return {
            items: await shiftViewsInTx(db, ctx, page),
            nextCursor: rows.length > take ? page[page.length - 1].id : null,
        };
    });
}

/** Take the employer's turn, then read the employment under it. */
async function lockedEmploymentInTx(db: PrismaTx, ctx: RequestContext, employmentId: string): Promise<TimeEmployment> {
    const where = { id: employmentId, ...openEmploymentWhere(ctx) };
    const known = isErpRecordId(employmentId)
        ? await db.erpEmployment.findFirst({ where: { tenantId: ctx.tenantId, ...where }, select: { bookId: true } })
        : null;
    if (known) {
        await lockTimeMonthsInTx(db, ctx.tenantId, known.bookId);
        const [employment] = await readTimeEmploymentsInTx(db, ctx.tenantId, where, 1);
        if (employment) return employment;
    }
    throw notFound('Employment not found.', { reason: 'ERP_HR_NOT_FOUND' });
}

/** The contract in force on a day the person may be planned or have worked, or a refusal naming why not. */
function termsForShift(e: TimeEmployment, kind: ShiftKind, day: CalendarDay): ContractTerms {
    if (e.registeredStartOn === null || !['READY_TO_START', 'ACTIVE', 'ENDED'].includes(e.status)) {
        throw new ConflictError('The hire is not registered yet, so no time can be planned or recorded.', { reason: 'ERP_HR_NOT_REGISTERED' });
    }
    if (day < e.registeredStartOn) {
        throw new ConflictError('The day is before the registered start of work.', { reason: 'ERP_HR_SHIFT_BEFORE_REGISTERED_START' });
    }
    if (kind === 'WORKED' && (e.actualStartOn === null || day < e.actualStartOn)) {
        throw new ConflictError('The day is before the recorded first day at work.', { reason: 'ERP_HR_SHIFT_BEFORE_START' });
    }
    if (e.endedOn !== null && day > e.endedOn) {
        throw new ConflictError('The day is after the end of the employment.', { reason: 'ERP_HR_SHIFT_AFTER_END' });
    }
    const terms = versionInForce(e.versions, day);
    if (!terms) throw new ConflictError('No contract is in force on that day.', { reason: 'ERP_HR_SHIFT_NO_CONTRACT' });
    return terms;
}

function refuseApprovedMonth(): never {
    throw new ConflictError('That month is approved for payroll. Reopen it before you change its time.', { reason: 'ERP_TIME_MONTH_APPROVED' });
}

function refuseOverlap(): never {
    throw new ConflictError('The employee already has a shift at that time.', { reason: 'ERP_HR_SHIFT_OVERLAP' });
}

function refuseReusedCommand(): never {
    throw new ConflictError('This command id was used for a different request.', { reason: 'ERP_HR_COMMAND_REUSED' });
}

/** Write shifts; the database's own answers to an overlap or a used command id read as the API's. */
async function writeShifts<T>(write: () => Promise<T>): Promise<T> {
    try {
        return await asHrRefusal(write);
    } catch (err) {
        const text = !isAppError(err) && err instanceof Error ? err.message : '';
        if (text.includes('ErpShift_no_overlap')) refuseOverlap();
        throw err;
    }
}

/** The person's shifts of one kind that still count, touching a span of days. */
async function liveShiftsInTx(db: PrismaTx, tenantId: string, employmentId: string, kind: ShiftKind, from: CalendarDay, to: CalendarDay) {
    return db.erpShift.findMany({
        where: {
            tenantId, employmentId, shiftKind: kind, shiftStatus: { not: 'VOIDED' },
            // The day before may run past midnight, and the last day into the next.
            workedOn: { gte: dayAsDate(addCalendarDays(from, -1)), lte: dayAsDate(addCalendarDays(to, 1)) },
        },
        select: { id: true, workedOn: true, startsAt: true, endsAt: true, breakMinutes: true, overtimeMinutes: true },
        orderBy: { startsAt: 'asc' },
        take: ONE_PERSON_SHIFTS_MAX,
    });
}

const overlaps = (a: Pick<ShiftTimes, 'startsAt' | 'endsAt'>, b: Pick<ShiftTimes, 'startsAt' | 'endsAt'>) =>
    a.startsAt < b.endsAt && b.startsAt < a.endsAt;

/** The days of a span the person is away on, by an approved absence. */
async function daysAwayInTx(db: PrismaTx, tenantId: string, employmentId: string, from: CalendarDay, to: CalendarDay) {
    const rows = await db.erpAbsence.findMany({
        where: { tenantId, employmentId, absenceStatus: 'APPROVED', startsOn: { lte: dayAsDate(to) }, endsOn: { gte: dayAsDate(from) } },
        select: { startsOn: true, endsOn: true },
        take: ONE_PERSON_SHIFTS_MAX,
    });
    return (day: CalendarDay) => rows.some((a) => dateAsDay(a.startsOn) <= day && day <= dateAsDay(a.endsOn));
}

/** The same, asked for the days of several people's shifts at once. */
async function awayDaysOfInTx(db: PrismaTx, tenantId: string, shifts: readonly ShiftRow[]) {
    if (shifts.length === 0) return () => false;
    const rows = await db.erpAbsence.findMany({
        where: {
            tenantId, absenceStatus: 'APPROVED',
            OR: shifts.map((r) => ({ employmentId: r.employmentId, startsOn: { lte: r.workedOn }, endsOn: { gte: r.workedOn } })),
        },
        select: { employmentId: true, startsOn: true, endsOn: true },
        take: shifts.length * ONE_PERSON_SHIFTS_MAX,
    });
    return (employmentId: string, day: CalendarDay) =>
        rows.some((a) => a.employmentId === employmentId && dateAsDay(a.startsOn) <= day && day <= dateAsDay(a.endsOn));
}

export interface RecordShiftInput {
    employmentId: string;
    shiftKind: ShiftKind;
    /** The local day the shift starts. */
    workedOn: string;
    /** Minutes from that day's midnight; `endMinute` past 1440 is the next day. */
    startMinute: number;
    endMinute: number;
    breakMinutes: number;
    /** The planned shift this worked one confirms, when its times were corrected first. */
    plannedShiftId?: string | null;
    commandId: string;
}

function timesOf(input: RecordShiftInput, day: CalendarDay, timeZone: string): ShiftTimes {
    const at = (minute: number) =>
        minute < 1440 ? localInstant(day, minute, timeZone) : localInstant(addCalendarDays(day, 1), minute - 1440, timeZone);
    const times = { startsAt: at(input.startMinute), endsAt: at(input.endMinute), breakMinutes: input.breakMinutes };
    if (workedMinutes(times) <= 0 || times.endsAt.getTime() - times.startsAt.getTime() > DAY_MS) {
        throw badRequest('A shift ends after it starts, lasts at most 24 hours and is longer than its break.', { reason: 'ERP_HR_SHIFT_TIMES_INVALID' });
    }
    return times;
}

/** Record a shift, planned or worked. The same command replays its first answer. */
export async function recordShift(ctx: RequestContext, input: RecordShiftInput): Promise<ShiftView & { replayed: boolean }> {
    await assertErpHr(ctx, 'manage', 'ErpShift');
    const commandId = assertErpCommandId(input.commandId);
    const day = requireDay(input.workedOn, 'workedOn');
    const { startMinute, endMinute, breakMinutes } = input;
    if (![startMinute, endMinute, breakMinutes].every(Number.isInteger) || startMinute < 0 || startMinute >= 1440
        || endMinute <= startMinute || endMinute >= 2880 || breakMinutes < 0) {
        throw badRequest('Give the start, the end and the break in whole minutes.', { reason: 'ERP_HR_SHIFT_TIMES_INVALID' });
    }
    const plannedShiftId = input.plannedShiftId ?? null;
    if (plannedShiftId !== null && input.shiftKind !== 'WORKED') {
        throw badRequest('Only a worked shift confirms a planned one.', { reason: 'ERP_FIELD_INVALID', field: 'plannedShiftId' });
    }
    await assertNotOwnRecord(ctx, 'employment', input.employmentId);
    return writeShifts(() => runInTenantContext(ctx, async (db) => {
        const e = await lockedEmploymentInTx(db, ctx, input.employmentId);
        const times = timesOf(input, day, e.timeZone);
        const earlier = await db.erpShift.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: shiftSelect });
        if (earlier) {
            const same = earlier.employmentId === e.id && earlier.shiftKind === input.shiftKind && dateAsDay(earlier.workedOn) === day
                && earlier.startsAt.getTime() === times.startsAt.getTime() && earlier.endsAt.getTime() === times.endsAt.getTime()
                && earlier.breakMinutes === breakMinutes && earlier.plannedShiftId === plannedShiftId && earlier.recordedByUserId === actorId(ctx);
            if (!same) refuseReusedCommand();
            return { ...(await shiftViewsInTx(db, ctx, [earlier]))[0], replayed: true };
        }
        const terms = termsForShift(e, input.shiftKind, day);
        if (input.shiftKind === 'WORKED' && times.startsAt.getTime() > Date.now()) {
            throw new ConflictError('Worked time is recorded once it has begun.', { reason: 'ERP_HR_SHIFT_IN_FUTURE' });
        }
        if ((await approvedMonthsInTx(db, ctx.tenantId, [{ bookId: e.bookId, day }])).size > 0) refuseApprovedMonth();
        if ((await daysAwayInTx(db, ctx.tenantId, e.id, day, day))(day)) {
            throw new ConflictError('The employee is away on that day.', { reason: 'ERP_HR_SHIFT_DURING_ABSENCE' });
        }
        const near = await liveShiftsInTx(db, ctx.tenantId, e.id, input.shiftKind, day, day);
        if (near.some((s) => overlaps(s, times))) refuseOverlap();
        if (plannedShiftId !== null) await assertPlanWaitsInTx(db, ctx, plannedShiftId, e.id, day);
        const overtimeMinutes = input.shiftKind === 'WORKED'
            ? overtimeBeside(near.filter((s) => dateAsDay(s.workedOn) === day), workedMinutes(times), terms, day)
            : 0;
        const made = await db.erpShift.create({
            data: {
                tenantId: ctx.tenantId, employmentId: e.id, shiftKind: input.shiftKind, workedOn: dayAsDate(day), ...times,
                overtimeMinutes, recordedByUserId: actorId(ctx), plannedShiftId, commandId,
            },
            select: shiftSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_SHIFT_RECORDED', entityType: 'ErpShift', entityId: made.id,
            detailsJson: {
                category: 'custom', event: 'erp_shift_recorded', employmentId: e.id, shiftKind: input.shiftKind, workedOn: day,
                workedMinutes: workedMinutes(times), overtimeMinutes, ...(plannedShiftId !== null ? { plannedShiftId } : {}),
            },
        });
        return { ...(await shiftViewsInTx(db, ctx, [made]))[0], replayed: false };
    }));
}

/** The plan a corrected shift confirms: this person's, on this day, and confirmed by nothing else that counts. */
async function assertPlanWaitsInTx(db: PrismaTx, ctx: RequestContext, plannedShiftId: string, employmentId: string, day: CalendarDay): Promise<void> {
    const plan = isErpRecordId(plannedShiftId)
        ? await db.erpShift.findFirst({ where: { id: plannedShiftId, tenantId: ctx.tenantId, employmentId }, select: shiftSelect })
        : null;
    if (!plan) throw notFound('Shift not found.', { reason: 'ERP_HR_NOT_FOUND' });
    if (plan.shiftKind !== 'PLANNED' || plan.shiftStatus !== 'RECORDED' || dateAsDay(plan.workedOn) !== day) {
        throw new ConflictError('That is not a planned shift of this day.', { reason: 'ERP_HR_SHIFT_NOT_PLANNED' });
    }
    const confirmed = await db.erpShift.findFirst({
        where: { tenantId: ctx.tenantId, plannedShiftId, shiftStatus: { not: 'VOIDED' } }, select: { id: true },
    });
    if (confirmed) throw new ConflictError('This planned shift is already confirmed as worked.', { reason: 'ERP_HR_SHIFT_CONFIRMED' });
}

type DayShift = ShiftTimes & { readonly overtimeMinutes: number };
const dayTotal = (shifts: readonly DayShift[]) => ({
    worked: shifts.reduce((n, s) => n + workedMinutes(s), 0),
    overtime: shifts.reduce((n, s) => n + s.overtimeMinutes, 0),
});

/** The overtime a further shift adds to a day, so two half days are not two whole ones. */
function overtimeBeside(others: readonly DayShift[], worked: number, terms: ContractTerms, day: CalendarDay): number {
    const before = dayTotal(others);
    return Math.min(worked, Math.max(0, overtimeOf(before.worked + worked, terms, day) - before.overtime));
}

export interface PlanShiftsInput {
    employmentId: string;
    from: string;
    to: string;
    commandId: string;
}

export interface PlannedShifts {
    readonly items: ShiftView[];
    readonly replayed: boolean;
}

/**
 * Plan the contract's shifts over a span: its week days less public holidays,
 * days away and days already planned. Days outside the employment are left
 * out; a span with nothing to plan is refused rather than answered empty.
 */
export async function planShifts(ctx: RequestContext, input: PlanShiftsInput): Promise<PlannedShifts> {
    await assertErpHr(ctx, 'manage', 'ErpShift');
    const command = assertErpCommandId(input.commandId);
    const from = requireDay(input.from, 'from');
    const to = requireDay(input.to, 'to');
    if (to < from || addCalendarDays(from, PLAN_DAYS_MAX - 1) < to) {
        throw badRequest('Plan from one day to a later one, at most 62 days.', { reason: 'ERP_HR_PLAN_RANGE_INVALID' });
    }
    await assertNotOwnRecord(ctx, 'employment', input.employmentId);
    // One command writes many rows: each carries the command, what it asked for and its day.
    const prefix = `plan:${erpFingerprint(command).slice(0, 40)}:`;
    const stem = `${prefix}${erpFingerprint({ employmentId: input.employmentId, from, to, by: ctx.userId }).slice(0, 16)}:`;
    return writeShifts(() => runInTenantContext(ctx, async (db) => {
        const e = await lockedEmploymentInTx(db, ctx, input.employmentId);
        const planned = (start: string) => db.erpShift.findMany({
            where: { tenantId: ctx.tenantId, commandId: { startsWith: escapeLike(start) } },
            select: { ...shiftSelect, commandId: true }, orderBy: { startsAt: 'asc' }, take: PLAN_DAYS_MAX,
        });
        const earlier = await planned(prefix);
        if (earlier.length > 0) {
            if (!earlier.every((s) => s.commandId?.startsWith(stem))) refuseReusedCommand();
            return { items: await shiftViewsInTx(db, ctx, earlier), replayed: true };
        }
        termsForShift(e, 'PLANNED', e.registeredStartOn !== null && from < e.registeredStartOn && e.registeredStartOn <= to ? e.registeredStartOn : from);
        const start = e.registeredStartOn as string;
        const days = eachDay(from, to).filter((d) => d >= start && (e.endedOn === null || d <= e.endedOn));
        const closed = await approvedMonthsInTx(db, ctx.tenantId, days.map((day) => ({ bookId: e.bookId, day })));
        if (closed.size > 0) refuseApprovedMonth();
        const away = await daysAwayInTx(db, ctx.tenantId, e.id, from, to);
        const near = await liveShiftsInTx(db, ctx.tenantId, e.id, 'PLANNED', from, to);
        const data = days.flatMap((day) => {
            const terms = versionInForce(e.versions, day);
            if (!terms || !isScheduledDay(terms, day) || away(day)) return [];
            const times = plannedShift(terms, day, e.timeZone);
            if (near.some((s) => overlaps(s, times))) return [];
            return [{
                tenantId: ctx.tenantId, employmentId: e.id, shiftKind: 'PLANNED' as const, workedOn: dayAsDate(day), ...times,
                recordedByUserId: actorId(ctx), commandId: `${stem}${day}`,
            }];
        });
        if (data.length === 0) {
            throw new ConflictError('There is no day left to plan in this span.', { reason: 'ERP_HR_NOTHING_TO_PLAN' });
        }
        await db.erpShift.createMany({ data });
        await logEvent(db, ctx, {
            action: 'ERP_SHIFTS_PLANNED', entityType: 'ErpEmployment', entityId: e.id,
            detailsJson: { category: 'custom', event: 'erp_shifts_planned', from, to, shifts: data.length },
        });
        return { items: await shiftViewsInTx(db, ctx, await planned(stem)), replayed: false };
    }));
}

/**
 * Approve worked shifts, each on its own: one that cannot be approved says
 * why and stops none of the others. Nobody approves their own time.
 */
export async function approveShifts(ctx: RequestContext, input: { shiftIds: readonly string[] }): Promise<{ items: ShiftApprovalOutcome[] }> {
    await assertErpHr(ctx, 'approve', 'ErpShift');
    const ids = shiftIdsOf(input);
    const denied = new Map<string, string>();
    const items = await writeShifts(() => runInTenantContext(ctx, async (db) => {
        const { byId, closed } = await lockedShiftsInTx(db, ctx, ids);
        const own = await ownEmployeeIdsInTx(db, ctx);
        const now = new Date();
        const outcomes = ids.map((shiftId): ShiftApprovalOutcome => {
            const r = byId.get(shiftId);
            if (!r) return { shiftId, outcome: 'REFUSED', code: 'ERP_HR_NOT_FOUND' };
            if (r.shiftStatus === 'APPROVED') return { shiftId, outcome: 'UNCHANGED', code: null };
            const code = approvalRefusal(r, ctx.userId, own, now)
                ?? (closed.has(monthKey(r.employment.bookId, dateAsDay(r.workedOn))) ? 'ERP_TIME_MONTH_APPROVED' : null);
            if (code === 'ERP_HR_SHIFT_OWN' || code === 'ERP_HR_SELF_APPROVAL') denied.set(r.employmentId, code);
            return { shiftId, outcome: code === null ? 'APPROVED' : 'REFUSED', code };
        });
        const approved = outcomes.filter((o) => o.outcome === 'APPROVED').map((o) => o.shiftId);
        if (approved.length > 0) {
            await db.erpShift.updateMany({
                where: { tenantId: ctx.tenantId, id: { in: approved }, shiftStatus: 'RECORDED' },
                data: { shiftStatus: 'APPROVED', approvedByUserId: actorId(ctx), approvedAt: now, version: { increment: 1 } },
            });
            await logEvent(db, ctx, {
                action: 'ERP_SHIFTS_APPROVED', entityType: 'ErpShift', entityId: approved.length === 1 ? approved[0] : 'batch',
                detailsJson: { category: 'custom', event: 'erp_shifts_approved', shiftIds: approved },
            });
        }
        return outcomes;
    }));
    for (const [employmentId, code] of denied) await recordErpDenial(ctx, 'ErpEmployment', employmentId, code);
    return { items };
}

/**
 * Confirm planned shifts as worked at their planned times, each on its own.
 * The plan stays as it was; the worked shift names it and waits for approval
 * by somebody else. One already confirmed changes nothing.
 */
export async function confirmShifts(ctx: RequestContext, input: { shiftIds: readonly string[] }): Promise<{ items: ShiftConfirmationOutcome[] }> {
    await assertErpHr(ctx, 'manage', 'ErpShift');
    const ids = shiftIdsOf(input);
    const denied = new Set<string>();
    const items = await writeShifts(() => runInTenantContext(ctx, async (db) => {
        const { byId, closed } = await lockedShiftsInTx(db, ctx, ids);
        const rows = [...byId.values()].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
        const own = await ownEmployeeIdsInTx(db, ctx);
        const employments = new Map(
            (await readTimeEmploymentsInTx(db, ctx.tenantId, { id: { in: rows.map((r) => r.employmentId) } }, ids.length)).map((e) => [e.id, e]),
        );
        const worked: Array<Awaited<ReturnType<typeof workedNearInTx>>[number]> = await workedNearInTx(db, ctx.tenantId, rows);
        const away = await awayDaysOfInTx(db, ctx.tenantId, rows);
        const now = new Date();
        const data: Prisma.ErpShiftCreateManyInput[] = [];
        const confirmed: string[] = [];
        // In the order they were worked: a day's overtime counts the earlier shifts.
        const decide = (r: ShiftRow): ShiftConfirmationOutcome => {
            const refuse = (code: string): ShiftConfirmationOutcome => ({ shiftId: r.id, outcome: 'REFUSED', code });
            const others = worked.filter((w) => w.employmentId === r.employmentId);
            const refusal = confirmRefusal(r, own, now);
            if (refusal === 'ERP_HR_OWN_RECORD') denied.add(r.employmentId);
            if (refusal !== null) return refuse(refusal);
            if (others.some((w) => w.plannedShiftId === r.id)) return { shiftId: r.id, outcome: 'UNCHANGED', code: null };
            const day = dateAsDay(r.workedOn);
            const terms = termsOrCode(employments.get(r.employmentId), day);
            if (typeof terms === 'string') return refuse(terms);
            if (closed.has(monthKey(r.employment.bookId, day))) return refuse('ERP_TIME_MONTH_APPROVED');
            if (away(r.employmentId, day)) return refuse('ERP_HR_SHIFT_DURING_ABSENCE');
            if (others.some((w) => overlaps(w, r))) return refuse('ERP_HR_SHIFT_OVERLAP');
            const times = { startsAt: r.startsAt, endsAt: r.endsAt, breakMinutes: r.breakMinutes };
            const overtimeMinutes = overtimeBeside(others.filter((w) => dateAsDay(w.workedOn) === day), workedMinutes(times), terms, day);
            const made = { employmentId: r.employmentId, workedOn: r.workedOn, ...times, overtimeMinutes, plannedShiftId: r.id };
            worked.push(made);
            data.push({ ...made, tenantId: ctx.tenantId, shiftKind: 'WORKED', recordedByUserId: actorId(ctx) });
            confirmed.push(r.id);
            return { shiftId: r.id, outcome: 'CONFIRMED', code: null };
        };
        const outcomes = new Map(rows.map((r) => [r.id, decide(r)]));
        if (data.length > 0) {
            await db.erpShift.createMany({ data });
            await logEvent(db, ctx, {
                action: 'ERP_SHIFTS_CONFIRMED', entityType: 'ErpShift', entityId: confirmed.length === 1 ? confirmed[0] : 'batch',
                detailsJson: { category: 'custom', event: 'erp_shifts_confirmed', plannedShiftIds: confirmed },
            });
        }
        return ids.map((shiftId) => outcomes.get(shiftId) ?? { shiftId, outcome: 'REFUSED' as const, code: 'ERP_HR_NOT_FOUND' });
    }));
    for (const employmentId of denied) await recordErpDenial(ctx, 'ErpEmployment', employmentId, 'ERP_HR_OWN_RECORD');
    return { items };
}

function shiftIdsOf(input: { shiftIds: readonly string[] }): string[] {
    const ids = [...new Set(input.shiftIds)];
    if (ids.length === 0 || ids.length > 100) {
        throw badRequest('Name 1 to 100 shifts.', { reason: 'ERP_HR_SHIFT_IDS_INVALID' });
    }
    return ids;
}

/** Take every employer's turn these shifts need, then read them and their approved months under it. */
async function lockedShiftsInTx(db: PrismaTx, ctx: RequestContext, ids: readonly string[]) {
    const where = { tenantId: ctx.tenantId, id: { in: [...ids] }, employment: openEmploymentWhere(ctx) };
    const books = await db.erpShift.findMany({ where, select: { employment: { select: { bookId: true } } }, take: ids.length });
    for (const bookId of [...new Set(books.map((b) => b.employment.bookId))].sort()) {
        await lockTimeMonthsInTx(db, ctx.tenantId, bookId);
    }
    const rows = await db.erpShift.findMany({ where, select: shiftSelect, take: ids.length });
    const closed = await approvedMonthsInTx(
        db, ctx.tenantId, rows.map((r) => ({ bookId: r.employment.bookId, day: dateAsDay(r.workedOn) })),
    );
    return { byId: new Map(rows.map((r) => [r.id, r])), closed };
}

/** The contract in force on a worked day, or the code of why no work counts there. */
function termsOrCode(e: TimeEmployment | undefined, day: CalendarDay): ContractTerms | string {
    if (!e) return 'ERP_HR_NOT_FOUND';
    try {
        return termsForShift(e, 'WORKED', day);
    } catch (err) {
        const reason = isAppError(err) ? (err.details as { reason?: unknown } | undefined)?.reason : undefined;
        if (typeof reason === 'string') return reason;
        throw err;
    }
}

/** Take a shift out of the count for good; the right one is recorded as a new shift. */
export async function voidShift(ctx: RequestContext, shiftId: string, input: { expectedVersion: number }): Promise<ShiftView> {
    await assertErpHr(ctx, 'manage', 'ErpShift', shiftId);
    await assertNotOwnRecord(ctx, 'shift', shiftId);
    return writeShifts(() => runInTenantContext(ctx, async (db) => {
        const where = { tenantId: ctx.tenantId, id: shiftId, employment: openEmploymentWhere(ctx) };
        const known = isErpRecordId(shiftId)
            ? await db.erpShift.findFirst({ where, select: { employment: { select: { bookId: true } } } })
            : null;
        if (!known) throw notFound('Shift not found.', { reason: 'ERP_HR_NOT_FOUND' });
        await lockTimeMonthsInTx(db, ctx.tenantId, known.employment.bookId);
        const shift = await db.erpShift.findFirst({ where, select: shiftSelect });
        if (!shift) throw notFound('Shift not found.', { reason: 'ERP_HR_NOT_FOUND' });
        if (shift.version !== input.expectedVersion) throw erpStaleVersion('shift', (await shiftViewsInTx(db, ctx, [shift]))[0]);
        if (shift.shiftStatus === 'VOIDED') {
            throw new ConflictError('This shift is already voided.', { reason: 'ERP_HR_SHIFT_VOIDED' });
        }
        const day = dateAsDay(shift.workedOn);
        if ((await approvedMonthsInTx(db, ctx.tenantId, [{ bookId: shift.employment.bookId, day }])).size > 0) refuseApprovedMonth();
        if (shift.shiftKind === 'WORKED') await assertOvertimeStandsInTx(db, ctx, shift, day);
        const voided = await db.erpShift.update({
            where: { id: shift.id, tenantId: ctx.tenantId },
            data: { shiftStatus: 'VOIDED', voidedByUserId: actorId(ctx), voidedAt: new Date(), version: { increment: 1 } },
            select: shiftSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_SHIFT_VOIDED', entityType: 'ErpShift', entityId: shift.id,
            detailsJson: { category: 'custom', event: 'erp_shift_voided', employmentId: shift.employmentId, workedOn: day, from: shift.shiftStatus },
        });
        return (await shiftViewsInTx(db, ctx, [voided]))[0];
    }));
}

/**
 * A shift's overtime was counted after the day's earlier ones and is never
 * rewritten, so an earlier one is voided only once the later is.
 */
async function assertOvertimeStandsInTx(db: PrismaTx, ctx: RequestContext, shift: ShiftRow, day: CalendarDay): Promise<void> {
    const sameDay = (await liveShiftsInTx(db, ctx.tenantId, shift.employmentId, 'WORKED', day, day)).filter((s) => dateAsDay(s.workedOn) === day);
    const others = sameDay.filter((s) => s.id !== shift.id);
    if (others.length === 0) return;
    const [employment] = await readTimeEmploymentsInTx(db, ctx.tenantId, { id: shift.employmentId }, 1);
    const terms = versionInForce(employment.versions, day);
    if (!terms) return;
    const stands = (shifts: readonly DayShift[]) => {
        const t = dayTotal(shifts);
        return t.overtime === overtimeOf(t.worked, terms, day);
    };
    // A day the contract was corrected under never stood; its shifts may be voided in any order.
    if (stands(sameDay) && !stands(others)) {
        throw new ConflictError('Void the later shift of that day first: its overtime was counted after this one.', { reason: 'ERP_HR_SHIFT_LATER_COUNTED' });
    }
}
