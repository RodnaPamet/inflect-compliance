/**
 * The source of a payroll month, frozen per employment (Inflect Business P23):
 * contract versions in force, the schedule, the approved time, sickness,
 * agreed components, insurance terms and what earlier months carry forward.
 *
 * Everything is read in the caller's transaction, after the time month's lock,
 * so the approval that is checked is the approval that is used. Nothing here
 * decides pay: a gap is frozen as it is, and the engine isolates the person.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, internal } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, periodBounds } from '@/lib/erp/books';
import { eachDay, isScheduledDay, liveVersions, versionInForce } from '@/lib/erp/hr/contracts';
import { earnedLeaveDays, leaveBalance } from '@/lib/erp/hr/leave';
import { ERP_PAY_CODES } from '@/lib/erp/hr/months';
import { parseAmountMinor } from '@/lib/erp/ledger';
import { sicknessEpisodesForMonth, sicknessSpells, type SicknessCertificate } from '@/lib/erp/payroll/episodes';
import { monthOfDay } from '@/lib/erp/payroll/deadlines';
import { reliefsForMonth } from '@/lib/erp/payroll/reliefs';
import { payrollEngineOf } from '@/lib/erp/payroll/rulesets';
import {
    type AgreedMonth, type ContractSegment, type PayrollInput, type PayrollRuleset, type PayslipFigures,
} from '@/lib/erp/payroll/types';
import { addCalendarDays } from '@/lib/working-days';
import { employedFrom, leaveStanding, readLeaveLedgersInTx } from '../leave-ledger';
import { timeMonthContentHash } from '../months';
import { readTimeEmploymentsInTx, type TimeEmployment } from '../time-employments';
import { componentsInForceInTx } from './components';
import { payTermsInForceInTx } from './pay-terms';
import { reliefsInForceInTx } from './reliefs';

/** As many as one time approval covers. */
export const PAY_RUN_PEOPLE_MAX = 2_000;
/** Each code at most twice: what was found, and what a reopened month took away. */
const PAY_CODE_LINES = 2 * ERP_PAY_CODES.length;
const ROWS_MAX = 100_000;
/** How far back a spell of sickness is followed. Its paid days are long over by then. */
const SICKNESS_DAYS_BACK = 400;

export interface PayMonth {
    readonly periodCode: string;
    readonly startsOn: string;
    readonly endsOn: string;
}

export function payMonth(periodCode: string): PayMonth {
    const { startsOn, endsOn } = periodBounds(periodCode);
    return { periodCode, startsOn, endsOn };
}

export interface ApprovedMonth {
    readonly revision: number;
    readonly contentHash: string;
    readonly timeOf: ReadonlyMap<string, PayrollInput['time']>;
}

const tooLarge = () => new ConflictError('This month holds more records than one approval can cover.', { reason: 'ERP_HR_MONTH_TOO_LARGE' });
function bounded<T>(rows: T[], max: number): T[] {
    if (rows.length > max) throw tooLarge();
    return rows;
}

/** The live approval of a month's time, checked against its own hash (as `readApprovedTimeForPayroll` does). */
export async function approvedMonthInTx(db: PrismaTx, tenantId: string, bookId: string, periodCode: string): Promise<ApprovedMonth> {
    const last = await db.erpTimeMonthApproval.findFirst({
        where: { tenantId, bookId, periodCode },
        orderBy: { revision: 'desc' },
        select: { id: true, revision: true, contentHash: true, approvalStatus: true },
    });
    if (last?.approvalStatus !== 'APPROVED') {
        throw new ConflictError('The time of this month is not approved for payroll.', { reason: 'ERP_HR_MONTH_NOT_APPROVED' });
    }
    const max = PAY_RUN_PEOPLE_MAX * PAY_CODE_LINES;
    const lines = bounded(await db.erpTimeMonthLine.findMany({
        where: { tenantId, approvalId: last.id },
        select: { employmentId: true, payCode: true, minutes: true, days: true, adjustedMinutes: true, adjustedDays: true },
        take: max + 1,
    }), max);
    if (timeMonthContentHash({ bookId, periodCode, revision: last.revision }, lines) !== last.contentHash) {
        throw new ConflictError('The approved time of this month no longer matches what was approved.', { reason: 'ERP_HR_MONTH_ALTERED' });
    }
    const timeOf = new Map<string, Record<string, { minutes: number; days: number }>>();
    for (const l of lines) {
        // A reopened month keeps a line it took everything from.
        if (l.minutes === 0 && l.days === 0) continue;
        const time = timeOf.get(l.employmentId) ?? {};
        time[l.payCode] = { minutes: l.minutes, days: l.days };
        timeOf.set(l.employmentId, time);
    }
    return { revision: last.revision, contentHash: last.contentHash, timeOf };
}

/** Who is employed in a month: nobody without a registered start by its end, nobody gone before it began. */
export function employedInMonth(month: Pick<PayMonth, 'startsOn' | 'endsOn'>) {
    return {
        status: { in: ['READY_TO_START', 'ACTIVE', 'ENDED'] },
        registeredStartOn: { lte: dayAsDate(month.endsOn) },
        OR: [{ endedOn: null }, { endedOn: { gte: dayAsDate(month.startsOn) } }],
    } satisfies Prisma.ErpEmploymentWhereInput;
}

/** Everybody the book employs in the month, and whoever else the caller names. */
async function employmentsInTx(
    db: PrismaTx, tenantId: string, bookId: string, month: PayMonth, also: readonly string[], timed: readonly string[],
): Promise<TimeEmployment[]> {
    // Named again beside the month: somebody with approved time or an earlier payslip is never left out quietly.
    const named = [...new Set([...also, ...timed])];
    const found = await readTimeEmploymentsInTx(db, tenantId, { bookId, OR: [employedInMonth(month), { id: { in: named } }] }, PAY_RUN_PEOPLE_MAX + 1);
    return bounded(found, PAY_RUN_PEOPLE_MAX);
}

/** Where `effectiveFiguresInTx` keeps one person's month. */
export const figuresKey = (employmentId: string, month: string) => `${employmentId}:${month}`;

/** The payslips in effect in some months: each person's from the last approved run that worked them out. */
export async function effectiveFiguresInTx(
    db: PrismaTx, tenantId: string, bookId: string, employmentIds: readonly string[], months: readonly string[],
): Promise<Map<string, PayslipFigures>> {
    const slips = bounded(await db.erpPayslip.findMany({
        where: {
            tenantId, employmentId: { in: [...employmentIds] }, slipStatus: 'CALCULATED',
            run: { bookId, runStatus: 'APPROVED', periodCode: { in: [...months] } },
        },
        select: { id: true, employmentId: true, run: { select: { periodCode: true, sequence: true } } },
        take: ROWS_MAX + 1,
    }), ROWS_MAX);
    const latest = new Map<string, { id: string; sequence: number }>();
    for (const s of slips) {
        const key = figuresKey(s.employmentId, s.run.periodCode);
        const seen = latest.get(key);
        if (!seen || seen.sequence < s.run.sequence) latest.set(key, { id: s.id, sequence: s.run.sequence });
    }
    const keyOf = new Map([...latest].map(([key, s]) => [s.id, key]));
    const rows = await db.erpPayslip.findMany({
        where: { tenantId, id: { in: [...keyOf.keys()] } }, select: { id: true, payslipFigures: true }, take: ROWS_MAX,
    });
    const out = new Map<string, PayslipFigures>();
    for (const r of rows) {
        const key = keyOf.get(r.id);
        if (key !== undefined && r.payslipFigures !== null) out.set(key, JSON.parse(r.payslipFigures) as PayslipFigures);
    }
    return out;
}

/**
 * The same, less what lapsed by the last day of work (КТ чл. 224, ал. 1: leave
 * whose right has not lapsed). Months before the third calculation keep the
 * count they were approved with.
 */
async function unlapsedLeaveInTx(db: PrismaTx, tenantId: string, ended: readonly TimeEmployment[]): Promise<Map<string, number>> {
    if (ended.length === 0) return new Map();
    const ledgers = await readLeaveLedgersInTx(db, tenantId, ended.map((e) => e.id));
    return new Map(ended.map((e) => {
        const ledger = ledgers.get(e.id);
        if (!ledger || e.endedOn === null || employedFrom(e) === null) return [e.id, 0];
        return [e.id, Math.max(0, leaveStanding(e, ledger, e.endedOn).years.available)];
    }));
}

/** Unused leave of the people whose employment ended in the month, in working days. */
async function unusedLeaveInTx(db: PrismaTx, tenantId: string, ended: readonly TimeEmployment[]): Promise<Map<string, number>> {
    if (ended.length === 0) return new Map();
    const rows = bounded(await db.erpLeaveEntry.findMany({
        where: { tenantId, employmentId: { in: ended.map((e) => e.id) } },
        select: { employmentId: true, entryKind: true, days: true, entryOn: true },
        take: ROWS_MAX + 1,
    }), ROWS_MAX);
    const entriesOf = Map.groupBy(rows.map((r) => ({ ...r, entryOn: dateAsDay(r.entryOn) })), (r) => r.employmentId);
    return new Map(ended.map((e) => {
        const entries = entriesOf.get(e.id) ?? [];
        const through = e.endedOn;
        const start = employedFrom(e);
        if (through === null || start === null) return [e.id, 0];
        // The opening balance holds everything earned before its day.
        const openedOn = entries.find((m) => m.entryKind === 'OPENING')?.entryOn;
        const from = openedOn !== undefined && openedOn > start ? openedOn : start;
        const earned = earnedLeaveDays(e.versions, from, through, through);
        const { available } = leaveBalance(entries.filter((m) => m.entryKind === 'OPENING' || m.entryOn <= through), earned, through);
        // Leave taken in advance is a matter between the two parties, never a deduction made here.
        return [e.id, Math.max(0, available)];
    }));
}

export interface MoneyTerms {
    readonly salaryMinor: number;
    readonly currency: string;
    readonly occupationCode: string;
}

/** The pay in each contract version. A salary that does not read as an amount is 0, which isolates the person. */
async function moneyTermsInTx(db: PrismaTx, tenantId: string, employmentIds: readonly string[]): Promise<Map<string, MoneyTerms>> {
    const rows = bounded(await db.erpEmploymentContractVersion.findMany({
        where: { tenantId, employmentId: { in: [...employmentIds] } },
        select: { id: true, baseSalary: true, salaryCurrency: true, occupationCode: true },
        take: ROWS_MAX + 1,
    }), ROWS_MAX);
    return new Map(rows.map((v) => [v.id, {
        salaryMinor: parseAmountMinor(v.baseSalary) ?? 0, currency: v.salaryCurrency, occupationCode: v.occupationCode,
    }]));
}

/** One person's month under each contract version, in calendar order. */
export function segmentsOf(e: TimeEmployment, month: PayMonth, away: ReadonlySet<string>, money: ReadonlyMap<string, MoneyTerms>): ContractSegment[] {
    const start = employedFrom(e);
    if (start === null) return [];
    const from = start > month.startsOn ? start : month.startsOn;
    const to = e.endedOn !== null && e.endedOn < month.endsOn ? e.endedOn : month.endsOn;
    const out: { -readonly [K in keyof ContractSegment]: ContractSegment[K] }[] = [];
    for (const day of eachDay(from, to)) {
        const v = versionInForce(e.versions, day);
        if (!v) continue;
        let last = out[out.length - 1];
        if (last?.contractVersionId !== v.id) {
            const terms = money.get(v.id);
            if (!terms) throw internal('A contract version in force has no pay terms.');
            last = {
                contractVersionId: v.id, from: day, to: day, salaryMinor: terms.salaryMinor, currency: terms.currency,
                dailyMinutes: v.dailyMinutes, scheduledDays: 0, absentDays: 0,
            };
            out.push(last);
        }
        last.to = day;
        if (!isScheduledDay(v, day)) continue;
        last.scheduledDays += 1;
        if (away.has(day)) last.absentDays += 1;
    }
    return out;
}

function scheduledDaysOf(e: Pick<TimeEmployment, 'versions'>, from: string, to: string): number {
    const first = liveVersions(e.versions)[0];
    if (!first) return 0;
    return eachDay(from, to).filter((d) => isScheduledDay(versionInForce(e.versions, d) ?? first, d)).length;
}

/** The whole month's working days on the person's schedule, before and after the employment too. */
export function monthScheduledDaysOf(e: Pick<TimeEmployment, 'versions'>, month: PayMonth): number {
    return scheduledDaysOf(e, month.startsOn, month.endsOn);
}

/** What a contract agreed for the whole month of one day: the salary in force on it and that month's permanent allowances. */
export function agreedMonthOf(
    e: Pick<TimeEmployment, 'versions'>, day: string, money: ReadonlyMap<string, MoneyTerms>,
    components: readonly { readonly componentKind: string; readonly amountMinor: number }[], currency: string,
): AgreedMonth | null {
    const version = versionInForce(e.versions, day);
    const terms = version ? money.get(version.id) : undefined;
    if (!terms || terms.salaryMinor <= 0 || terms.currency !== currency) return null;
    const allowances = components.filter((c) => c.componentKind === 'PERMANENT_ALLOWANCE').reduce((n, c) => n + c.amountMinor, 0);
    return { monthlyMinor: terms.salaryMinor + allowances, scheduledDays: monthScheduledDaysOf(e, payMonth(monthOfDay(day))) };
}

/** The employments whose person has another one with the same employer in the month. */
export function secondEmploymentIds(employed: ReadonlyArray<Pick<TimeEmployment, 'id' | 'employeeId'>>): Set<string> {
    return new Set([...Map.groupBy(employed, (e) => e.employeeId).values()].filter((of) => of.length > 1).flatMap((of) => of.map((e) => e.id)));
}

export interface FreezeMonth {
    readonly bookId: string;
    readonly month: PayMonth;
    readonly ruleset: PayrollRuleset;
    readonly time: ApprovedMonth;
    /** Employments an earlier run of the month already paid. */
    readonly also: readonly string[];
}

/** One frozen input for every employment of the month, in employment number order. */
export async function freezePayrollInputsInTx(db: PrismaTx, tenantId: string, f: FreezeMonth): Promise<PayrollInput[]> {
    const { month, ruleset } = f;
    const employments = await employmentsInTx(db, tenantId, f.bookId, month, f.also, [...f.time.timeOf.keys()]);
    const ids = employments.map((e) => e.id);
    const money = await moneyTermsInTx(db, tenantId, ids);
    const terms = await payTermsInForceInTx(db, tenantId, ids, month.periodCode);
    const components = await componentsInForceInTx(db, tenantId, ids, month.periodCode);
    // A month whose rules give no reliefs freezes nothing about them, so its inputs are what they were.
    const reliefs = ruleset.childRelief === undefined ? null : await reliefsInForceInTx(db, tenantId, ids, month.periodCode);
    const reliefsOf = (id: string) => {
        const stated = reliefs?.get(id);
        return stated ? reliefsForMonth(stated.facts, month.periodCode, stated.id) : null;
    };
    const absences = bounded(await db.erpAbsence.findMany({
        where: {
            tenantId, employmentId: { in: ids }, absenceStatus: 'APPROVED', startsOn: { lte: dayAsDate(month.endsOn) },
            OR: [
                { endsOn: { gte: dayAsDate(month.startsOn) } },
                { absenceKind: 'SICKNESS', endsOn: { gte: dayAsDate(addCalendarDays(month.startsOn, 0 - SICKNESS_DAYS_BACK)) } },
            ],
        },
        select: { id: true, employmentId: true, absenceKind: true, startsOn: true, endsOn: true },
        take: ROWS_MAX + 1,
    }), ROWS_MAX);
    const absencesOf = Map.groupBy(
        absences.map((a) => ({ ...a, startsOn: dateAsDay(a.startsOn), endsOn: dateAsDay(a.endsOn) })), (a) => a.employmentId,
    );
    const certificatesOf = (id: string): SicknessCertificate[] =>
        (absencesOf.get(id) ?? []).filter((a) => a.absenceKind === 'SICKNESS').map(({ id: absenceId, startsOn, endsOn }) => ({ id: absenceId, startsOn, endsOn }));

    const previous = monthOfDay(addCalendarDays(month.startsOn, -1));
    const onsetMonths = [...new Set(ids
        .flatMap((id) => sicknessSpells(certificatesOf(id)))
        .filter((s) => s.onsetOn < month.startsOn && s.endsOn >= month.startsOn)
        .map((s) => monthOfDay(s.onsetOn)))].sort();
    const carried = await effectiveFiguresInTx(db, tenantId, f.bookId, ids, [...new Set([previous, ...onsetMonths])]);
    // A few months at most: a spell is followed back `SICKNESS_DAYS_BACK` days.
    const componentsOfOnset = new Map<string, Awaited<ReturnType<typeof componentsInForceInTx>>>();
    for (const m of onsetMonths) componentsOfOnset.set(m, await componentsInForceInTx(db, tenantId, ids, m));
    const byDay = payrollEngineOf(ruleset) === 'payroll-engine/3';
    const unused = await (byDay ? unlapsedLeaveInTx : unusedLeaveInTx)(
        db, tenantId, employments.filter((e) => e.endedOn !== null && monthOfDay(e.endedOn) === month.periodCode),
    );

    const segmentsBy = new Map(employments.map((e) => {
        const away = new Set((absencesOf.get(e.id) ?? []).flatMap((a) => {
            const from = a.startsOn > month.startsOn ? a.startsOn : month.startsOn;
            return eachDay(from, a.endsOn < month.endsOn ? a.endsOn : month.endsOn);
        }));
        return [e.id, segmentsOf(e, month, away, money)];
    }));
    const doubled = secondEmploymentIds(employments.filter((e) => (segmentsBy.get(e.id) ?? []).length > 0));

    return employments.map((e): PayrollInput => {
        const segments = segmentsBy.get(e.id) ?? [];
        const latest = segments[segments.length - 1];
        const insured = terms.get(e.id);
        const start = employedFrom(e);
        const leave = carried.get(figuresKey(e.id, previous))?.carry;
        return {
            engine: payrollEngineOf(ruleset),
            employmentId: e.id,
            periodCode: month.periodCode,
            // Without recorded terms the empty id isolates the person before any other value is read.
            worker: {
                kind: insured?.workerKind ?? 'STANDARD', category: insured?.labourCategory ?? 'III', cohort: insured?.pensionCohort ?? 'BORN_FROM_1960',
                occupationGroup: (latest && money.get(latest.contractVersionId)?.occupationCode.slice(0, 1)) ?? '',
                payTermsId: insured?.id ?? '',
            },
            monthScheduledDays: monthScheduledDaysOf(e, month),
            segments,
            time: f.time.timeOf.get(e.id) ?? {},
            sickness: start === null ? [] : sicknessEpisodesForMonth({
                startsOn: month.startsOn, endsOn: month.endsOn, certificates: certificatesOf(e.id), versions: e.versions,
                employedFrom: start, employedTo: e.endedOn, employerSickDays: ruleset.employerSickDays,
                dailyGrossOfMonth: (m) => carried.get(figuresKey(e.id, m))?.carry.dailyGrossMinor ?? null,
                agreedMonthOn: (day) => agreedMonthOf(e, day, money, componentsOfOnset.get(monthOfDay(day))?.get(e.id) ?? [], ruleset.currency),
            }),
            components: (components.get(e.id) ?? []).map((c) => ({ id: c.id, kind: c.componentKind, label: c.componentLabel, amountMinor: c.amountMinor })),
            leaveDailyMinor: leave?.leaveDailyMinor ?? null,
            leaveBaseMonthDays: leave?.leaveBaseMonthDays ?? null,
            unusedLeaveDays: unused.get(e.id) ?? 0,
            secondEmployment: doubled.has(e.id),
            ...(byDay ? { yearScheduledDays: scheduledDaysOf(e, `${month.periodCode.slice(0, 4)}-01-01`, `${month.periodCode.slice(0, 4)}-12-31`) } : {}),
            ...(reliefs === null ? {} : { reliefs: reliefsOf(e.id) }),
        };
    });
}
