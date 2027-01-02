/**
 * Overtime against the Labour Code (Inflect Business P32.3): what each person
 * worked over in a month, of every limit of КТ чл. 146, the case of чл. 144 it
 * was for, and who answers for what is past a limit.
 *
 * Overtime that was worked is recorded and paid whatever a limit says (чл.
 * 149 and 262), so nothing here removes or refuses an hour. A finding holds
 * the month's approval until somebody who approves time answers for it with a
 * reason; the answer names the findings it was given for, and is asked again
 * when they change. Months before 2027 were kept without cases or orders, so
 * their findings are shown and hold nothing.
 *
 * Somebody under 18 is known from their ЕГН alone, and the finding says no
 * more than that the person may not work overtime, as it does of everybody
 * else КТ чл. 147 protects.
 */
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, internal, notFound } from '@/lib/errors/types';
import { canonicalJson } from '@/lib/canonical-json';
import { keyedChangeDigest } from '@/lib/security/encryption';
import { addCalendarDays } from '@/lib/working-days';
import { dateAsDay, dayAsDate, isPeriodCode, periodBounds, type PeriodBounds } from '@/lib/erp/books';
import { overtimeMinutes, overtimeSpan } from '@/lib/erp/hr/attendance';
import { isoWeekDay, versionInForce } from '@/lib/erp/hr/contracts';
import {
    adultOn, LABOUR_LIMITS_FROM, OVERTIME_CASES, OVERTIME_PERSON_STATEMENTS, overtimeReadFrom, overtimeStanding, overtimeWorkOf,
    type OvertimeFinding, type OvertimeStanding,
} from '@/lib/erp/hr/labour-limits';
import type { OvertimeCaseFacts, OvertimeCaseInput, OvertimeMonthView, OvertimePersonView, OvertimeShiftView } from '@/lib/erp/hr/labour-wire';
import { erpStaleVersion, isErpRecordId } from '../policy';
import { labourRecordsInTx, labourText, writeLabourRecordInTx, type LabourRecord } from './labour-records';
import { yearOvertimeHoursInTx } from './payroll/overtime-agreements';
import { assertNotOwnRecord, ownEmployeeIdsInTx } from './own';
import { assertErpHr, holdsHrKey, openEmploymentWhere } from './policy';
import { actorId, asHrRefusal, employeeNamesInTx, lockTimeMonthsInTx, memberNamesInTx, requireDay } from './records';
import { birthDaysInTx } from './statutory';
import { readTimeEmploymentsInTx, type TimeEmployment } from './time-employments';

const SHIFTS_MAX = 100_000;
const PEOPLE_MAX = 2_000;

const shiftSelect = {
    id: true, employmentId: true, shiftStatus: true, workedOn: true, startsAt: true, endsAt: true, breakMinutes: true, overtimeMinutes: true,
} as const;
/** A worked shift some of which is overtime. */
export interface OvertimeShiftRow {
    readonly id: string;
    readonly employmentId: string;
    readonly shiftStatus: 'RECORDED' | 'APPROVED';
    readonly workedOn: string;
    readonly startsAt: Date;
    readonly endsAt: Date;
    readonly breakMinutes: number;
    readonly overtimeMinutes: number;
}

export interface OvertimeOfPerson {
    readonly employment: TimeEmployment;
    /** The month's own, the earliest first. */
    readonly shifts: readonly OvertimeShiftRow[];
    readonly cases: ReadonlyMap<string, LabourRecord<'OVERTIME_CASE'>>;
    readonly standing: OvertimeStanding;
    readonly findingsHash: string;
    readonly acknowledgement: LabourRecord<'OVERTIME_ACKNOWLEDGED'> | null;
    /** Nothing was found, or somebody answered for exactly this. */
    readonly settled: boolean;
}

function requirePeriod(value: unknown): PeriodBounds {
    if (!isPeriodCode(value)) throw badRequest('A period is YYYY-MM.', { reason: 'ERP_FIELD_INVALID', field: 'period' });
    return periodBounds(value);
}

/** The overtime of these people between two days, voided shifts left out. */
export async function overtimeShiftsInTx(
    db: PrismaTx, tenantId: string, employmentIds: readonly string[], from: string, to: string,
): Promise<OvertimeShiftRow[]> {
    const rows = await db.erpShift.findMany({
        where: {
            tenantId, employmentId: { in: [...employmentIds] }, shiftKind: 'WORKED', shiftStatus: { not: 'VOIDED' }, overtimeMinutes: { gt: 0 },
            workedOn: { gte: dayAsDate(from), lte: dayAsDate(to) },
        },
        select: shiftSelect, orderBy: [{ startsAt: 'asc' }, { id: 'asc' }], take: SHIFTS_MAX + 1,
    });
    if (rows.length > SHIFTS_MAX) throw new ConflictError('This month holds more records than one approval can cover.', { reason: 'ERP_HR_MONTH_TOO_LARGE' });
    return rows.map((r) => {
        if (r.shiftStatus === 'VOIDED') throw internal('A voided shift was read as time.');
        return { ...r, shiftStatus: r.shiftStatus, workedOn: dateAsDay(r.workedOn) };
    });
}

/** The hash an answer names. Keyed: the figures of one person's month are few enough to guess. */
const findingsHashOf = (employmentId: string, periodCode: string, findings: readonly OvertimeFinding[]) =>
    keyedChangeDigest('erp-overtime-findings/1', canonicalJson({ employmentId, periodCode, findings }));

/** Everybody of `employments` with overtime in the month, held to every limit. */
export async function overtimeOfMonthInTx(
    db: PrismaTx, tenantId: string, bookId: string, month: PeriodBounds, employments: readonly TimeEmployment[],
): Promise<Map<string, OvertimeOfPerson>> {
    const all = await overtimeShiftsInTx(db, tenantId, employments.map((e) => e.id), overtimeReadFrom(month.startsOn), month.endsOn);
    const shiftsOf = Map.groupBy(all, (s) => s.employmentId);
    const inMonth = (s: OvertimeShiftRow) => s.workedOn >= month.startsOn;
    const people = employments.filter((e) => shiftsOf.get(e.id)?.some(inMonth));
    if (people.length === 0) return new Map();
    const ids = people.map((e) => e.id);
    const cases = await labourRecordsInTx(db, tenantId, 'OVERTIME_CASE', ids);
    const answers = await labourRecordsInTx(db, tenantId, 'OVERTIME_ACKNOWLEDGED', ids, [month.periodCode]);
    const born = await birthDaysInTx(db, tenantId, people.map((e) => e.employeeId));
    const { hours } = await yearOvertimeHoursInTx(db, tenantId, bookId, Number(month.startsOn.slice(0, 4)));
    return new Map(people.map((e): [string, OvertimeOfPerson] => {
        const shifts = shiftsOf.get(e.id) ?? [];
        const stated = cases.get(e.id) ?? new Map<string, LabourRecord<'OVERTIME_CASE'>>();
        const bornOn = born.get(e.employeeId);
        const standing = overtimeStanding({
            month, versions: e.versions, yearLimitMinutes: hours * 60, adultFrom: bornOn === undefined ? null : adultOn(bornOn),
            work: shifts.map((s) => overtimeWorkOf(s, e.versions, e.timeZone, stated.get(s.id)?.facts ?? null)),
        });
        const findingsHash = findingsHashOf(e.id, month.periodCode, standing.findings);
        const acknowledgement = answers.get(e.id)?.get(month.periodCode) ?? null;
        return [e.id, {
            employment: e, shifts: shifts.filter(inMonth), cases: stated, standing, findingsHash, acknowledgement,
            settled: standing.findings.length === 0 || acknowledgement?.facts.findingsHash === findingsHash,
        }];
    }));
}

/** Whether a month waits for its findings to be answered for. */
export const answersForOvertime = (periodCode: string): boolean => periodCode >= LABOUR_LIMITS_FROM;

function shiftViewOf(o: OvertimeOfPerson, s: OvertimeShiftRow): OvertimeShiftView {
    const e = o.employment;
    const of = overtimeMinutes(s, s.overtimeMinutes, e.timeZone, versionInForce(e.versions, s.workedOn)?.workDays ?? []);
    const span = overtimeSpan(s, s.overtimeMinutes);
    const stated = o.cases.get(s.id);
    return {
        shiftId: s.id, workedOn: s.workedOn, shiftStatus: s.shiftStatus, startsAt: span.from.toISOString(), endsAt: span.to.toISOString(), timeZone: e.timeZone,
        workingDayMinutes: of.workingDay, restDayMinutes: of.restDay, holidayMinutes: of.holiday, nightMinutes: of.night,
        caseNo: stated?.recordNo ?? 0, stated: stated?.facts ?? null,
    };
}

async function peopleViewsInTx(db: PrismaTx, ctx: RequestContext, month: PeriodBounds, people: readonly OvertimeOfPerson[]): Promise<OvertimePersonView[]> {
    const names = await employeeNamesInTx(db, ctx.tenantId, people.map((o) => o.employment.employeeId));
    const by = await memberNamesInTx(db, ctx.tenantId, people.map((o) => o.acknowledgement?.recordedByUserId ?? null));
    const own = await ownEmployeeIdsInTx(db, ctx);
    return people.map((o) => {
        const e = o.employment;
        const others = !own.has(e.employeeId);
        const answer = o.acknowledgement;
        return {
            employmentId: e.id, employmentNumber: e.employmentNumber, employeeName: names.get(e.employeeId) ?? null,
            use: o.standing.use, findings: o.standing.findings, findingsHash: o.findingsHash,
            acknowledgement: answer && {
                recordNo: answer.recordNo, current: o.settled, reason: answer.facts.reason, byName: by.get(answer.recordedByUserId) ?? null, at: answer.recordedAt.toISOString(),
            },
            shifts: o.shifts.map((s) => shiftViewOf(o, s)),
            can: { recordCase: others && holdsHrKey(ctx, 'manage'), acknowledge: others && !o.settled && answersForOvertime(month.periodCode) && holdsHrKey(ctx, 'approve') },
        };
    });
}

/** Everybody's overtime in a month of one employer. */
export async function readOvertimeMonth(ctx: RequestContext, period: string, query: { readonly bookId: string }): Promise<OvertimeMonthView> {
    await assertErpHr(ctx, 'view', 'ErpTimeMonth');
    const month = requirePeriod(period);
    return runInTenantContext(ctx, async (db) => {
        const book = isErpRecordId(query.bookId) ? await db.erpBook.findFirst({ where: { id: query.bookId, tenantId: ctx.tenantId }, select: { id: true } }) : null;
        if (!book) throw notFound('Month not found.', { reason: 'ERP_HR_NOT_FOUND' });
        const employments = await readTimeEmploymentsInTx(db, ctx.tenantId, {
            bookId: book.id, ...openEmploymentWhere(ctx),
            shifts: { some: { shiftKind: 'WORKED', shiftStatus: { not: 'VOIDED' }, overtimeMinutes: { gt: 0 }, workedOn: { gte: dayAsDate(month.startsOn), lte: dayAsDate(month.endsOn) } } },
        }, PEOPLE_MAX + 1);
        if (employments.length > PEOPLE_MAX) throw new ConflictError('This month holds more records than one approval can cover.', { reason: 'ERP_HR_MONTH_TOO_LARGE' });
        const people = await overtimeOfMonthInTx(db, ctx.tenantId, book.id, month, employments);
        const { hours } = await yearOvertimeHoursInTx(db, ctx.tenantId, book.id, Number(month.startsOn.slice(0, 4)));
        return {
            bookId: book.id, periodCode: month.periodCode, enforced: answersForOvertime(month.periodCode), yearHours: hours,
            people: await peopleViewsInTx(db, ctx, month, [...people.values()]),
        };
    });
}

// ─── The case a shift's overtime was for ──────────────────────────────────

function checkCase(input: OvertimeCaseInput, shift: { readonly workedOn: string }): OvertimeCaseFacts {
    const invalid = (field: string) => ({ reason: 'ERP_FIELD_INVALID', field });
    if (!OVERTIME_CASES.includes(input.overtimeCase)) throw badRequest('Choose one of the cases of Labour Code art. 144.', invalid('overtimeCase'));
    if (!OVERTIME_PERSON_STATEMENTS.includes(input.person)) throw badRequest('Choose one of the offered values.', invalid('person'));
    const orderedOn = requireDay(input.orderedOn, 'orderedOn');
    // The order is given at least 24 hours before (НРВПО чл. 15, ал. 1), but for the urgent cases; a later one is refused, an early one is not judged.
    if (orderedOn > shift.workedOn) throw badRequest('Overtime is ordered before it is worked.', invalid('orderedOn'));
    const agreedOn = input.agreedOn === null ? null : requireDay(input.agreedOn, 'agreedOn');
    if ((input.person === 'AGREED_IN_WRITING') !== (agreedOn !== null)) throw badRequest('Write the day of the consent when there is one, and only then.', invalid('agreedOn'));
    if (agreedOn !== null && agreedOn > shift.workedOn) throw badRequest('The consent is given before the overtime is worked.', invalid('agreedOn'));
    const restDayOn = input.restDayOn === null ? null : requireDay(input.restDayOn, 'restDayOn');
    if (restDayOn !== null) {
        // КТ чл. 153, ал. 4: in the working week that follows.
        const monday = addCalendarDays(shift.workedOn, 8 - isoWeekDay(shift.workedOn));
        if (restDayOn < monday || restDayOn > addCalendarDays(monday, 6)) throw badRequest('The rest is given in the week after the one that was worked.', invalid('restDayOn'));
    }
    return { overtimeCase: input.overtimeCase, orderNumber: labourText(input.orderNumber, 'orderNumber', 100), orderedOn, person: input.person, agreedOn, restDayOn };
}

/** Record which case of чл. 144 a shift's overtime was for, and its order. A change is the next record. */
export async function recordOvertimeCase(
    ctx: RequestContext, shiftId: string, input: OvertimeCaseInput,
): Promise<OvertimeCaseFacts & { readonly caseNo: number; readonly replayed: boolean }> {
    await assertErpHr(ctx, 'manage', 'ErpShift', shiftId);
    await assertNotOwnRecord(ctx, 'shift', shiftId);
    return asHrRefusal(() => runInTenantContext(ctx, async (db) => {
        const where = { id: shiftId, tenantId: ctx.tenantId, shiftKind: 'WORKED' as const, employment: openEmploymentWhere(ctx) };
        const select = { id: true, employmentId: true, shiftStatus: true, workedOn: true, overtimeMinutes: true, employment: { select: { bookId: true } } } as const;
        const seen = isErpRecordId(shiftId) ? await db.erpShift.findFirst({ where, select }) : null;
        if (!seen) throw notFound('Shift not found.', { reason: 'ERP_HR_NOT_FOUND' });
        await lockTimeMonthsInTx(db, ctx.tenantId, seen.employment.bookId);
        const shift = await db.erpShift.findFirstOrThrow({ where, select });
        if (shift.shiftStatus === 'VOIDED' || shift.overtimeMinutes === 0) {
            throw new ConflictError('This shift has no overtime.', { reason: 'ERP_LABOUR_NO_OVERTIME' });
        }
        const facts = checkCase(input, { workedOn: dateAsDay(shift.workedOn) });
        const wrote = await writeLabourRecordInTx(db, ctx, { recordKind: 'OVERTIME_CASE', employmentId: shift.employmentId, subjectKey: shift.id }, facts, input.expectedNo);
        if (!wrote.replayed) {
            await logEvent(db, ctx, {
                action: 'ERP_OVERTIME_CASE_RECORDED', entityType: 'ErpShift', entityId: shift.id,
                // Neither the person's statement nor the order: who may not work overtime is theirs to know.
                detailsJson: { category: 'custom', event: 'erp_overtime_case_recorded', recordId: wrote.id, recordNo: wrote.recordNo, overtimeCase: facts.overtimeCase },
            });
        }
        return { ...facts, caseNo: wrote.recordNo, replayed: wrote.replayed };
    }));
}

/** Answer, with a reason, for what one person's month found. It names the findings on screen. */
export async function acknowledgeOvertime(
    ctx: RequestContext, period: string, employmentId: string, input: { readonly findingsHash: string; readonly reason: string; readonly expectedNo: number },
): Promise<OvertimePersonView & { readonly replayed: boolean }> {
    await assertErpHr(ctx, 'approve', 'ErpEmployment', employmentId);
    await assertNotOwnRecord(ctx, 'employment', employmentId);
    const month = requirePeriod(period);
    const reason = labourText(input.reason, 'reason', 1_000);
    return asHrRefusal(() => runInTenantContext(ctx, async (db) => {
        const where = { id: employmentId, ...openEmploymentWhere(ctx) };
        const [seen] = isErpRecordId(employmentId) ? await readTimeEmploymentsInTx(db, ctx.tenantId, where, 1) : [];
        if (!seen) throw notFound('Employment not found.', { reason: 'ERP_HR_NOT_FOUND' });
        await lockTimeMonthsInTx(db, ctx.tenantId, seen.bookId);
        const readInTx = async () => (await overtimeOfMonthInTx(db, ctx.tenantId, seen.bookId, month, [seen])).get(seen.id);
        const found = await readInTx();
        if (!found || found.standing.findings.length === 0) {
            throw new ConflictError('Nothing in this month asks for an answer.', { reason: 'ERP_LABOUR_NOTHING_TO_ANSWER' });
        }
        if (found.findingsHash !== input.findingsHash) throw erpStaleVersion('overtime', { findingsHash: found.findingsHash });
        const wrote = await writeLabourRecordInTx(
            db, ctx, { recordKind: 'OVERTIME_ACKNOWLEDGED', employmentId: seen.id, subjectKey: month.periodCode }, { findingsHash: found.findingsHash, reason }, input.expectedNo,
        );
        if (!wrote.replayed) {
            await logEvent(db, ctx, {
                action: 'ERP_OVERTIME_ACKNOWLEDGED', entityType: 'ErpEmployment', entityId: seen.id,
                detailsJson: {
                    category: 'custom', event: 'erp_overtime_acknowledged', periodCode: month.periodCode, recordId: wrote.id, recordNo: wrote.recordNo,
                    acknowledgedByUserId: actorId(ctx), findings: found.standing.findings.length,
                },
            });
        }
        const after = await readInTx();
        if (!after) throw internal('The overtime of this month was not read again.');
        return { ...(await peopleViewsInTx(db, ctx, month, [after]))[0], replayed: wrote.replayed };
    }));
}
