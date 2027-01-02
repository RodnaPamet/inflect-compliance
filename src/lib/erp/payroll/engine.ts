/**
 * Gross to net, one person and one month (Inflect Business P23.2). Pure: no
 * clock, no database, no randomness, so the same frozen input always gives the
 * same payslip.
 *
 * Every line is worked out in whole numbers from the values it names and
 * rounded once, half up, to a cent. The state insurance funds are one
 * contribution in law, so they are rounded once together for each side and the
 * cents then divided among them. A case the engine has no rule for is
 * ISOLATED for a specialist: it is never estimated.
 *
 * The readings an accountant still has to confirm: work on a public holiday
 * that falls on a week day earns the day and the supplement; overtime and
 * holiday supplements are counted on the salary alone.
 *
 * From `payroll-engine/3` the time says on which kind of day overtime was
 * worked, and each kind has its rate (Labour Code art. 262(1)). An employer
 * agrees one overtime rate; where the law's own minimum for the day is higher,
 * the minimum is paid. Overtime on a public holiday is paid once at the
 * holiday's rate (art. 262(1), point 3, and art. 264: twice the pay), never at
 * both supplements. Before it, pay codes did not say, so a rate below the
 * weekend minimum raises a notice.
 *
 * @module lib/erp/payroll/engine
 */
import { ERP_PAY_CODES, type ErpPayCodeName } from '@/lib/erp/hr/months';
import { monthOfDay } from './deadlines';
import { ZERO_TOTALS } from './delta';
import { employerProfileProblems, payrollEngineOf, rulesetCovers, scheduleKey } from './rulesets';
import {
    type ContractSegment,
    type FundAmount,
    type FundRate,
    type PayComponentKind,
    type PayrollEmployerProfile,
    type PayrollInput,
    type PayrollIsolation,
    type PayrollOutcome,
    type PayrollRuleset,
    type PayslipFigures,
    type PayslipLine,
    type PayslipSection,
    type PayslipTotals,
} from './types';

/** Every step a payslip can show. */
export const PAYSLIP_LINE_CODES = [
    'SALARY',
    'PERMANENT_ALLOWANCE',
    'PAID_LEAVE',
    'OVERTIME',
    'OVERTIME_REST_DAY',
    'OVERTIME_HOLIDAY',
    'HOLIDAY_SUPPLEMENT',
    'NIGHT_SUPPLEMENT',
    'EMPLOYER_SICK_PAY',
    'BONUS',
    'TAXABLE_BENEFIT',
    'TAX_ONLY_BENEFIT',
    'EXEMPT_ALLOWANCE',
    'FOOD_VOUCHER',
    'UNUSED_LEAVE',
    'INSURABLE_EARNINGS',
    'INSURANCE_FLOOR',
    'CEILING_ROOM',
    'INSURANCE_BASE',
    'SICKNESS_HEALTH_BASE',
    'UNPAID_LEAVE_HEALTH_BASE',
    'CONTRIBUTION',
    'SICKNESS_HEALTH',
    'UNPAID_LEAVE_HEALTH',
    'REDUCED_CAPACITY_RELIEF',
    'CHILD_RELIEF',
    'TAX_BASE',
    'INCOME_TAX',
    'VOUCHER_TAX',
    'NET_DEDUCTION',
    'NET_PAY',
    'EMPLOYER_COST',
] as const;
export type PayslipLineCode = (typeof PAYSLIP_LINE_CODES)[number];

/** Points for a specialist that do not stop a payslip. */
export const PAYROLL_NOTICES = [
    /** No earlier month gave a leave base, so leave is paid on this month's agreed pay. */
    'LEAVE_BASE_THIS_MONTH',
    /** A leave base of an earlier month came without its working days, so it was used as it is. */
    'LEAVE_BASE_NOT_ADJUSTED',
    /** Contributions are due on the occupation's minimum, not on what was earned. */
    'BASE_RAISED_TO_FLOOR',
    /** The contract changed in the month: supplements use the month's average hourly pay. */
    'SUPPLEMENT_HOURLY_AVERAGED',
    /** The contract changed in the month and some days were not worked in full: whole days were paid. */
    'SEGMENT_MINUTES_DIFFER',
    /** The overtime rate is below the weekend minimum, and the time does not say which day it was. */
    'OVERTIME_DAY_UNKNOWN',
    /** Both overtime and holiday hours: the same hours may carry both supplements. */
    'HOLIDAY_WITH_OVERTIME',
    /** The employer's sick days were paid, and nothing recorded says whether the person has the right to them. */
    'SICK_PAY_RIGHT_NOT_CHECKED',
    /** A relief was typed as an amount beside the ones the person stated: the same one may be counted twice. */
    'RELIEF_TYPED_AND_STATED',
] as const;
export type PayrollNotice = (typeof PAYROLL_NOTICES)[number];

/** The codes that came with the third calculation. An older one is never given them. */
const BY_DAY_CODES: readonly string[] = ['OVERTIME_REST_DAY', 'OVERTIME_HOLIDAY'];
/** A month's leave base needs this many worked days (Labour Code art. 177). */
const LEAVE_BASE_WORKED_DAYS = 10;
/** Overtime on a rest day (Labour Code art. 262). */
const REST_DAY_OVERTIME_BP = 7_500;
const FULL_DAY_MINUTES = 480;
const FULL_BP = 10_000;

const COMPONENT_KINDS: Readonly<Record<PayComponentKind, true>> = {
    PERMANENT_ALLOWANCE: true, BONUS: true, TAXABLE_BENEFIT: true, TAX_ONLY_BENEFIT: true,
    EXEMPT_ALLOWANCE: true, NET_DEDUCTION: true, TAX_RELIEF: true, INSURABLE_ELSEWHERE: true,
    FOOD_VOUCHER: true,
};

/** An exact amount of cents, not yet rounded. */
interface Exact {
    readonly over: bigint;
    readonly under: bigint;
}

const product = (values: readonly number[]) => values.reduce((n, v) => n * BigInt(v), BigInt(1));
const exact = (over: readonly number[], under: readonly number[] = []): Exact => ({ over: product(over), under: product(under) });
const times = (e: Exact, over: readonly number[], under: readonly number[] = []): Exact => ({ over: e.over * product(over), under: e.under * product(under) });
const plus = (a: Exact, b: Exact): Exact => ({ over: a.over * b.under + b.over * a.under, under: a.under * b.under });
const larger = (a: Exact, b: Exact): Exact => (a.over * b.under >= b.over * a.under ? a : b);
/** Rounded half up to a whole cent. Everything the engine rounds is zero or more. */
const cents = (e: Exact): number => Number((e.over * BigInt(2) + e.under) / (e.under * BigInt(2)));
const sum = (values: readonly number[]) => values.reduce((n, v) => n + v, 0);
/** A rounded total divided by weight: whole cents each, the cents left over to the largest remainders. */
function divided(totalMinor: number, weights: readonly number[]): number[] {
    const all = BigInt(sum(weights));
    if (all === BigInt(0)) return weights.map(() => 0);
    const parts = weights.map((w, i) => {
        const over = BigInt(totalMinor) * BigInt(w);
        return { i, whole: Number(over / all), left: over % all };
    });
    const spare = totalMinor - sum(parts.map((p) => p.whole));
    const first = [...parts].sort((a, b) => (a.left === b.left ? a.i - b.i : a.left > b.left ? -1 : 1)).slice(0, spare);
    return parts.map((p) => p.whole + (first.includes(p) ? 1 : 0));
}
const isUnits = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

const isolated = (isolation: PayrollIsolation): PayrollOutcome => ({ kind: 'ISOLATED', isolation });

/** Neighbouring segments with the same pay and hours are one: a change of job title pays nothing differently. */
function mergeSegments(segments: readonly ContractSegment[]): ContractSegment[] {
    const out: ContractSegment[] = [];
    for (const s of segments) {
        const last = out[out.length - 1];
        if (last && last.salaryMinor === s.salaryMinor && last.dailyMinutes === s.dailyMinutes) {
            out[out.length - 1] = { ...last, to: s.to, scheduledDays: last.scheduledDays + s.scheduledDays, absentDays: last.absentDays + s.absentDays };
        } else {
            out.push(s);
        }
    }
    return out;
}

/** Reliefs are stated under rules that give them, or not at all; a disabled child is one of the children. */
function reliefsAreSound({ reliefs }: PayrollInput, ruleset: PayrollRuleset): boolean {
    if (ruleset.childRelief === undefined) return reliefs === undefined;
    if (reliefs === null) return true;
    return reliefs !== undefined && reliefs.statementId !== '' && isUnits(reliefs.children) && isUnits(reliefs.disabledChildren)
        && reliefs.disabledChildren <= reliefs.children && typeof reliefs.reducedCapacity === 'boolean';
}

/** Whether every figure and date of an input can be calculated with at all. */
function inputIsSound(input: PayrollInput, ruleset: PayrollRuleset): boolean {
    if (input.engine !== payrollEngineOf(ruleset) || !rulesetCovers(ruleset, input.periodCode)) return false;
    if (!reliefsAreSound(input, ruleset)) return false;
    if (!isUnits(input.monthScheduledDays) || input.monthScheduledDays < 1 || input.monthScheduledDays > 31) return false;
    if (readsTheDay(ruleset) !== (input.yearScheduledDays !== undefined)) return false;
    if (input.yearScheduledDays !== undefined && (!isUnits(input.yearScheduledDays) || input.yearScheduledDays < 1 || input.yearScheduledDays > 366)) return false;
    if (!isUnits(input.unusedLeaveDays) || (input.leaveDailyMinor !== null && !isUnits(input.leaveDailyMinor))) return false;
    if (input.leaveBaseMonthDays != null && (!isUnits(input.leaveBaseMonthDays) || input.leaveBaseMonthDays < 1)) return false;
    let before = '';
    for (const s of input.segments) {
        if (monthOfDay(s.from) !== input.periodCode || monthOfDay(s.to) !== input.periodCode || s.from > s.to || s.from <= before) return false;
        if (!isUnits(s.dailyMinutes) || s.dailyMinutes < 1 || !isUnits(s.scheduledDays) || !isUnits(s.absentDays) || s.absentDays > s.scheduledDays) return false;
        before = s.to;
    }
    if (!Object.values(input.time).every((t) => isUnits(t.minutes) && isUnits(t.days))) return false;
    if (!input.components.every((c) => Object.hasOwn(COMPONENT_KINDS, c.kind) && isUnits(c.amountMinor))) return false;
    if (new Set(input.components.map((c) => c.id)).size !== input.components.length) return false;
    return input.sickness.every(
        (e) =>
            monthOfDay(e.onsetOn) <= input.periodCode &&
            isUnits(e.employerDays) &&
            isUnits(e.fundDays) &&
            e.employerDays <= ruleset.employerSickDays &&
            (e.onsetMonthDailyGrossMinor === null || isUnits(e.onsetMonthDailyGrossMinor)) &&
            (e.onsetMonthAgreed == null ||
                (isUnits(e.onsetMonthAgreed.monthlyMinor) && isUnits(e.onsetMonthAgreed.scheduledDays) && e.onsetMonthAgreed.scheduledDays > 0)),
    );
}

/** Whether the month has nothing of the person's: no contract in force, no time and no sickness. */
export function hasNoEmployment(input: PayrollInput): boolean {
    return input.segments.length === 0 && Object.keys(input.time).length === 0 && input.sickness.length === 0;
}

/** The first calculation never held the pay to the minimum wage, and a month it paid is worked out again as it was. */
const checksMinimumWage = (ruleset: PayrollRuleset) => payrollEngineOf(ruleset) !== 'payroll-engine/1';

/** Overtime by its day, and leave pay by the ordinance (P32.3). */
const readsTheDay = (ruleset: PayrollRuleset) => payrollEngineOf(ruleset) === 'payroll-engine/3';

/** Totals say what food vouchers were taxed only under rules that tax them. */
const withVoucherTax = (totals: PayslipTotals, ruleset: PayrollRuleset, voucherTaxMinor: number): PayslipTotals =>
    ruleset.foodVouchers === undefined ? totals : { ...totals, voucherTaxMinor };

/**
 * Whether the agreed pay is below the minimum wage for the hours agreed. The
 * minimum is of the BASIC pay, so no allowance counts towards it. Shorter days
 * are compared in proportion; work whose FULL day is shorter by law owes the
 * whole minimum, which only a person can see.
 */
function belowMinimumWage(s: ContractSegment, ruleset: PayrollRuleset): boolean {
    return s.salaryMinor * FULL_DAY_MINUTES < ruleset.minimumWageMinor * Math.min(s.dailyMinutes, FULL_DAY_MINUTES);
}

/**
 * The payslip of a month that pays nothing, for a correction of somebody who
 * turned out not to be employed in it. Nothing is worked out, so no rate and
 * no insurance terms are needed, and the leave base passes through untouched.
 */
export function zeroPayslip(input: PayrollInput, ruleset: PayrollRuleset): PayslipFigures {
    const line = (key: string, section: PayslipSection, code: PayslipLineCode, operands: PayslipLine['operands']): PayslipLine =>
        ({ key, section, code, amountMinor: 0, operands, rule: null, sourceId: null });
    return {
        engine: payrollEngineOf(ruleset),
        rulesetCode: ruleset.code,
        lines: [
            line('net', 'NET', 'NET_PAY', { cashGrossMinor: 0, employeeContributionsMinor: 0, incomeTaxMinor: 0, netDeductionsMinor: 0 }),
            line('employer-cost', 'EMPLOYER_COST', 'EMPLOYER_COST', { cashGrossMinor: 0, employerContributionsMinor: 0 }),
        ],
        totals: withVoucherTax(ZERO_TOTALS, ruleset, 0),
        funds: [],
        carry: { dailyGrossMinor: null, leaveDailyMinor: input.leaveDailyMinor, leaveBaseMonthDays: input.leaveBaseMonthDays ?? null },
        notices: [],
    };
}

export interface PayslipOptions {
    /**
     * A correction of somebody already paid: a month that leaves them owing,
     * such as one of unpaid leave alone, is a result. In a first payslip it is
     * a mistake somebody has to look at.
     */
    readonly netMayBeNegative?: boolean;
}

/** One person's month, or the reason a specialist has to take it. */
export function calculatePayslip(
    input: PayrollInput, ruleset: PayrollRuleset, profile: PayrollEmployerProfile, options: PayslipOptions = {},
): PayrollOutcome {
    // ─── Who and under what ───────────────────────────────────────────────
    if (input.worker.kind !== 'STANDARD') return isolated('WORKER_KIND_UNSUPPORTED');
    if (!input.worker.payTermsId) return isolated('PAY_TERMS_MISSING');
    if (input.segments.length === 0) return isolated('CONTRACT_NOT_IN_FORCE');
    if (input.segments.some((s) => (s.currency ?? ruleset.currency) !== ruleset.currency)) return isolated('CURRENCY_UNSUPPORTED');
    if (input.segments.some((s) => !Number.isSafeInteger(s.salaryMinor) || s.salaryMinor <= 0)) return isolated('SALARY_MISSING');
    const key = scheduleKey(input.worker.category, input.worker.cohort);
    const schedule = Object.hasOwn(ruleset.schedules, key) ? ruleset.schedules[key] : undefined;
    if (!schedule) return isolated('NO_SCHEDULE_FOR_CATEGORY');
    const group = input.worker.occupationGroup;
    if (!Object.hasOwn(profile.occupationFloorsMinor, group)) return isolated('OCCUPATION_FLOOR_MISSING');
    const fullFloor = profile.occupationFloorsMinor[group];
    if (employerProfileProblems(profile, ruleset).length > 0 || !inputIsSound(input, ruleset)) return isolated('INPUT_INVALID');

    if (input.secondEmployment === true && !input.components.some((c) => c.kind === 'INSURABLE_ELSEWHERE')) return isolated('SECOND_EMPLOYMENT');
    // What each rule set does not have. Vouchers and reliefs are the person's once a month, whatever the number of contracts.
    const vouchersMinor = sum(input.components.filter((c) => c.kind === 'FOOD_VOUCHER').map((c) => c.amountMinor));
    const stated = input.reliefs ?? null;
    if (vouchersMinor > 0 && ruleset.foodVouchers === undefined) return isolated('COMPONENT_NOT_IN_RULES');
    if (vouchersMinor > (ruleset.foodVouchers?.maximumMinor ?? 0)) return isolated('FOOD_VOUCHERS_ABOVE_LIMIT');
    if (input.secondEmployment === true && (vouchersMinor > 0 || (stated !== null && (stated.children > 0 || stated.reducedCapacity)))) {
        return isolated('SECOND_EMPLOYMENT_RELIEFS');
    }
    if (checksMinimumWage(ruleset) && input.segments.some((s) => s.scheduledDays > 0 && belowMinimumWage(s, ruleset))) return isolated('PAY_BELOW_MINIMUM');

    // ─── The month's time ─────────────────────────────────────────────────
    const byDay = readsTheDay(ruleset);
    const known: readonly string[] = byDay ? ERP_PAY_CODES : ERP_PAY_CODES.filter((c) => !BY_DAY_CODES.includes(c));
    if (Object.keys(input.time).some((code) => !known.includes(code))) return isolated('TIME_CODE_UNKNOWN');
    const units = (code: ErpPayCodeName) => (Object.hasOwn(input.time, code) ? input.time[code] : { minutes: 0, days: 0 });
    const monthDays = input.monthScheduledDays;
    const segments = mergeSegments(input.segments);
    const single = segments.length === 1 ? segments[0] : null;
    const scheduledDays = sum(segments.map((s) => s.scheduledDays));
    if (Object.keys(input.time).length === 0 && scheduledDays > 0) return isolated('TIME_MISSING');
    const regular = units('REGULAR');
    const paidLeaveDays = units('PAID_LEAVE').days;
    const unpaidLeaveDays = units('UNPAID_LEAVE').days;
    const sicknessDays = units('SICKNESS').days;
    const awayDays = paidLeaveDays + unpaidLeaveDays + sicknessDays;
    const workedDays = segments.map((s) => s.scheduledDays - s.absentDays);
    if (single && (scheduledDays > monthDays || awayDays > scheduledDays)) return isolated('INPUT_INVALID');
    // Paying the days that are known would settle the others at nothing, unasked.
    if (regular.days + awayDays < scheduledDays) return isolated('TIME_NOT_EXPLAINED');
    if (!single && (sum(workedDays) !== regular.days || scheduledDays - sum(workedDays) !== awayDays || scheduledDays > monthDays)) {
        return isolated('SEGMENT_DAYS_UNRECONCILED');
    }
    if (sum(input.sickness.map((e) => e.employerDays + e.fundDays)) !== sicknessDays) return isolated('SICKNESS_DAYS_UNRECONCILED');
    const beganEarlier = (onsetOn: string) => monthOfDay(onsetOn) < input.periodCode;
    if (input.sickness.some((e) => beganEarlier(e.onsetOn) && e.employerDays > 0 && (e.onsetMonthDailyGrossMinor === null || e.onsetMonthAgreed == null))) {
        return isolated('SICKNESS_ONSET_MONTH_UNKNOWN');
    }

    // ─── Earnings ─────────────────────────────────────────────────────────
    const lines: PayslipLine[] = [];
    const notices = new Set<PayrollNotice>();
    const line = (
        lineKey: string,
        section: PayslipSection,
        code: PayslipLineCode,
        amountMinor: number,
        operands: PayslipLine['operands'],
        rule: string | null = null,
        sourceId: string | null = null,
    ): number => {
        lines.push({ key: lineKey, section, code, amountMinor, operands, rule, sourceId });
        return amountMinor;
    };
    const of = (kind: PayComponentKind) => input.components.filter((c) => c.kind === kind);
    const total = (kind: PayComponentKind) => sum(of(kind).map((c) => c.amountMinor));

    const salary = single
        ? line(
              'salary', 'EARNINGS', 'SALARY',
              cents(exact([single.salaryMinor, regular.minutes], [monthDays, single.dailyMinutes])),
              { salaryMinor: single.salaryMinor, workedMinutes: regular.minutes, monthScheduledDays: monthDays, dailyMinutes: single.dailyMinutes },
              null, single.contractVersionId,
          )
        : sum(
              segments.map((s, i) =>
                  line(
                      `salary:${i + 1}`, 'EARNINGS', 'SALARY',
                      cents(exact([s.salaryMinor, workedDays[i]], [monthDays])),
                      { from: s.from, to: s.to, salaryMinor: s.salaryMinor, workedDays: workedDays[i], monthScheduledDays: monthDays },
                      null, s.contractVersionId,
                  ),
              ),
          );
    if (!single && sum(segments.map((s, i) => workedDays[i] * s.dailyMinutes)) !== regular.minutes) notices.add('SEGMENT_MINUTES_DIFFER');

    // The part of the month worked, never more than the whole of it.
    const fullMinutes = single ? monthDays * single.dailyMinutes : monthDays;
    const workedPart = Math.min(single ? regular.minutes : sum(workedDays), fullMinutes);
    const allowances = sum(
        of('PERMANENT_ALLOWANCE').map((c) =>
            line(
                `component:${c.id}`, 'EARNINGS', 'PERMANENT_ALLOWANCE',
                cents(exact([c.amountMinor, workedPart], [fullMinutes])),
                { label: c.label, monthlyMinor: c.amountMinor, worked: workedPart, full: fullMinutes },
                null, c.id,
            ),
        ),
    );

    // The month's agreed salary; with an amendment, by the days each version held.
    const weights = segments.map((s) => (scheduledDays > 0 ? s.scheduledDays : 1));
    const agreedMonthly: Exact = {
        over: segments.reduce((n, s, i) => n + BigInt(s.salaryMinor) * BigInt(weights[i]), BigInt(0)),
        under: BigInt(sum(weights)),
    };
    const fromThisMonth = input.leaveDailyMinor === null;
    const yearDays = input.yearScheduledDays;
    const ownDay: Exact =
        input.leaveDailyMinor === null
            ? yearDays !== undefined
                // The month's agreed pay over the year's average month of working days (НСОРЗ чл. 18, ал. 1, изр. 2).
                ? times(plus(agreedMonthly, exact([total('PERMANENT_ALLOWANCE')])), [12], [yearDays])
                : times(plus(agreedMonthly, exact([total('PERMANENT_ALLOWANCE')])), [], [monthDays])
            : input.leaveBaseMonthDays != null
              ? exact([input.leaveDailyMinor, input.leaveBaseMonthDays], [monthDays])
              : exact([input.leaveDailyMinor]);
    // A full day of leave is never paid under the minimum wage's day (НСОРЗ чл. 19, ал. 2).
    const fullDays = segments.every((s) => s.dailyMinutes >= FULL_DAY_MINUTES);
    const leaveDaily = byDay && fullDays ? larger(ownDay, exact([ruleset.minimumWageMinor], [monthDays])) : ownDay;
    const leaveOperands = {
        dailyMinor: cents(leaveDaily),
        ...(fromThisMonth
            ? {
                  agreedMonthlyMinor: cents(agreedMonthly) + total('PERMANENT_ALLOWANCE'),
                  ...(yearDays === undefined ? { monthScheduledDays: monthDays } : { yearScheduledDays: yearDays }),
              }
            : input.leaveBaseMonthDays != null
              ? { baseDailyMinor: input.leaveDailyMinor ?? 0, baseMonthDays: input.leaveBaseMonthDays, monthScheduledDays: monthDays }
              : {}),
        ...(leaveDaily === ownDay ? {} : { minimumWageMinor: ruleset.minimumWageMinor }),
    };
    if (paidLeaveDays + input.unusedLeaveDays > 0) {
        if (fromThisMonth) notices.add('LEAVE_BASE_THIS_MONTH');
        else if (input.leaveBaseMonthDays == null) notices.add('LEAVE_BASE_NOT_ADJUSTED');
    }
    const paidLeave =
        paidLeaveDays > 0
            ? line('paid-leave', 'EARNINGS', 'PAID_LEAVE', cents(times(leaveDaily, [paidLeaveDays])), { days: paidLeaveDays, ...leaveOperands }, 'leaveBase')
            : 0;

    // What a minute of agreed work earns; with an amendment, the month's average.
    const minuteDays = sum(workedDays) > 0 ? workedDays : weights;
    const perMinute: Exact = {
        over: segments.reduce((n, s, i) => n + BigInt(s.salaryMinor) * BigInt(minuteDays[i]), BigInt(0)),
        under: BigInt(monthDays) * BigInt(sum(segments.map((s, i) => s.dailyMinutes * minuteDays[i]))),
    };
    const hourlyMinor = cents(times(perMinute, [60]));
    const overtimeMinutes = units('OVERTIME').minutes;
    const holidayMinutes = units('HOLIDAY').minutes;
    const nightMinutes = units('NIGHT').minutes;
    const restDayOvertimeMinutes = units('OVERTIME_REST_DAY').minutes;
    const holidayOvertimeMinutes = units('OVERTIME_HOLIDAY').minutes;
    if (!single && overtimeMinutes + restDayOvertimeMinutes + holidayOvertimeMinutes + holidayMinutes > 0) notices.add('SUPPLEMENT_HOURLY_AVERAGED');
    if (!byDay && overtimeMinutes > 0 && profile.overtimeBp < REST_DAY_OVERTIME_BP) notices.add('OVERTIME_DAY_UNKNOWN');
    if (!byDay && overtimeMinutes > 0 && holidayMinutes > 0) notices.add('HOLIDAY_WITH_OVERTIME');
    const overtimeLine = (lineKey: string, code: PayslipLineCode, minutes: number, supplementBp: number, rule: string) =>
        minutes > 0
            ? line(
                  lineKey, 'EARNINGS', code, cents(times(perMinute, [minutes, FULL_BP + supplementBp], [FULL_BP])),
                  { minutes, hourlyMinor, supplementBp }, rule,
              )
            : 0;
    const overtime =
        overtimeLine('overtime', 'OVERTIME', overtimeMinutes, profile.overtimeBp, 'minimumOvertimeBp') +
        overtimeLine('overtime-rest-day', 'OVERTIME_REST_DAY', restDayOvertimeMinutes, Math.max(profile.overtimeBp, ruleset.minimumRestDayOvertimeBp ?? 0), 'minimumRestDayOvertimeBp') +
        overtimeLine('overtime-holiday', 'OVERTIME_HOLIDAY', holidayOvertimeMinutes, Math.max(profile.overtimeBp, profile.holidayBp), 'minimumHolidayBp');
    const holiday =
        holidayMinutes > 0
            ? line(
                  'holiday', 'EARNINGS', 'HOLIDAY_SUPPLEMENT',
                  cents(times(perMinute, [holidayMinutes, profile.holidayBp], [FULL_BP])),
                  { minutes: holidayMinutes, hourlyMinor, supplementBp: profile.holidayBp }, 'minimumHolidayBp',
              )
            : 0;
    const night =
        nightMinutes > 0
            ? line(
                  'night', 'EARNINGS', 'NIGHT_SUPPLEMENT',
                  cents(exact([nightMinutes, profile.nightPerHourMilli], [60, 1_000])),
                  { minutes: nightMinutes, perHourMilli: profile.nightPerHourMilli }, 'minimumNightPerHourMilli',
              )
            : 0;

    // The month's average day: what sick pay is measured by, here and in a later month.
    const earned = salary + allowances + overtime + holiday + night + paidLeave;
    const earnedDays = regular.days + paidLeaveDays;
    const agreedDailyOn = (day: string): Exact => {
        const s = segments.find((x) => day <= x.to) ?? segments[segments.length - 1];
        return exact([s.salaryMinor + total('PERMANENT_ALLOWANCE')], [monthDays]);
    };
    const averageDaily = earnedDays > 0 ? exact([earned], [earnedDays]) : null;
    const employerSickPay = sum(
        input.sickness
            .filter((e) => e.employerDays > 0)
            .map((e) => {
                // Measured by the month the sickness began in, whichever month its days are paid in.
                const earlier = beganEarlier(e.onsetOn);
                const agreed = earlier && e.onsetMonthAgreed != null
                    ? exact([e.onsetMonthAgreed.monthlyMinor], [e.onsetMonthAgreed.scheduledDays])
                    : agreedDailyOn(e.onsetOn);
                const average = earlier && e.onsetMonthDailyGrossMinor !== null ? exact([e.onsetMonthDailyGrossMinor]) : (averageDaily ?? agreed);
                return line(
                    `sick-pay:${e.onsetOn}`, 'EARNINGS', 'EMPLOYER_SICK_PAY',
                    cents(times(larger(average, agreed), [e.employerDays, ruleset.employerSickPayBp], [FULL_BP])),
                    {
                        days: e.employerDays, onsetOn: e.onsetOn, averageDailyMinor: cents(average),
                        agreedDailyMinor: cents(agreed), rateBp: ruleset.employerSickPayBp,
                    },
                    'employerSickPayBp', e.absenceIds[0] ?? null,
                );
            }),
    );

    const plain = (kind: 'BONUS' | 'TAXABLE_BENEFIT' | 'TAX_ONLY_BENEFIT' | 'EXEMPT_ALLOWANCE' | 'FOOD_VOUCHER') =>
        sum(of(kind).map((c) => line(`component:${c.id}`, 'EARNINGS', kind, c.amountMinor, { label: c.label }, null, c.id)));
    const bonus = plain('BONUS');
    const taxableBenefit = plain('TAXABLE_BENEFIT');
    const taxOnlyBenefit = plain('TAX_ONLY_BENEFIT');
    const exemptAllowance = plain('EXEMPT_ALLOWANCE');
    plain('FOOD_VOUCHER');
    const unusedLeave =
        input.unusedLeaveDays > 0
            ? line(
                  'unused-leave', 'EARNINGS', 'UNUSED_LEAVE', cents(times(leaveDaily, [input.unusedLeaveDays])),
                  { days: input.unusedLeaveDays, ...leaveOperands }, 'leaveBase',
              )
            : 0;

    // ─── Insurance bases ──────────────────────────────────────────────────
    const insurableCash = earned + employerSickPay + bonus;
    const insurable = line('insurable', 'INSURANCE_BASE', 'INSURABLE_EARNINGS', insurableCash + taxableBenefit, {
        cashMinor: insurableCash,
        benefitsMinor: taxableBenefit,
    });
    const employerSickDays = sum(input.sickness.map((e) => e.employerDays));
    if (employerSickDays > 0) notices.add('SICK_PAY_RIGHT_NOT_CHECKED');
    const insuredDays = Math.min(monthDays, Math.min(regular.days, sum(workedDays)) + paidLeaveDays + employerSickDays);
    const countedMinutes = sum(segments.map((s, i) => Math.min(s.dailyMinutes, FULL_DAY_MINUTES) * weights[i]));
    const floor = line(
        'floor', 'INSURANCE_BASE', 'INSURANCE_FLOOR',
        cents(exact([fullFloor, insuredDays, countedMinutes], [monthDays, FULL_DAY_MINUTES, sum(weights)])),
        {
            occupationGroup: group, fullFloorMinor: fullFloor, insuredDays, monthScheduledDays: monthDays,
            dailyMinutes: Math.round(countedMinutes / sum(weights)),
        },
        'insuranceFloor',
    );
    const elsewhere = total('INSURABLE_ELSEWHERE');
    const room = line(
        'room', 'INSURANCE_BASE', 'CEILING_ROOM', Math.max(0, ruleset.maximumBaseMinor - elsewhere),
        { maximumBaseMinor: ruleset.maximumBaseMinor, elsewhereMinor: elsewhere }, 'maximumBaseMinor',
    );
    const base = line('base', 'INSURANCE_BASE', 'INSURANCE_BASE', Math.min(Math.max(insurable, floor), room), {
        insurableMinor: insurable,
        floorMinor: floor,
        roomMinor: room,
    });
    if (base > insurable) notices.add('BASE_RAISED_TO_FLOOR');
    const fundSickDays = sicknessDays - employerSickDays;
    const sicknessBase =
        fundSickDays > 0
            ? line(
                  'sickness-health-base', 'INSURANCE_BASE', 'SICKNESS_HEALTH_BASE',
                  cents(exact([ruleset.selfInsuredMinimumMinor, fundSickDays], [monthDays])),
                  { selfInsuredMinimumMinor: ruleset.selfInsuredMinimumMinor, days: fundSickDays, monthScheduledDays: monthDays }, 'sicknessHealth',
              )
            : 0;
    const unpaidBase =
        unpaidLeaveDays > 0
            ? line(
                  'unpaid-leave-health-base', 'INSURANCE_BASE', 'UNPAID_LEAVE_HEALTH_BASE',
                  cents(exact([ruleset.selfInsuredMinimumMinor, unpaidLeaveDays], [2, monthDays])),
                  { selfInsuredMinimumMinor: ruleset.selfInsuredMinimumMinor, days: unpaidLeaveDays, monthScheduledDays: monthDays }, 'unpaidLeaveHealthBp',
              )
            : 0;

    // ─── Contributions, each side by itself ───────────────────────────────
    const share = (baseMinor: number, bp: number) => cents(exact([baseMinor, bp], [FULL_BP]));
    const accident: FundRate = { fund: 'WORK_ACCIDENT', employerBp: profile.workAccidentBp, employeeBp: 0 };
    const rates = [...schedule.filter((r) => r.fund !== 'HEALTH'), accident, ...schedule.filter((r) => r.fund === 'HEALTH')];
    const contributions = (side: 'employee' | 'employer') => {
        const bpOf = (r: FundRate) => (side === 'employee' ? r.employeeBp : r.employerBp);
        const together = rates.filter((r) => ruleset.roundedTogether.includes(r.fund));
        const togetherBp = sum(together.map(bpOf));
        const togetherMinor = share(base, togetherBp);
        const parts = divided(togetherMinor, together.map(bpOf));
        return rates.map((r) => {
            const bp = bpOf(r);
            if (bp === 0) return 0;
            const alone = share(base, bp);
            const at = together.indexOf(r);
            const amountMinor = at === -1 ? alone : parts[at];
            return line(
                `${side}:${r.fund}`, side === 'employee' ? 'EMPLOYEE_CONTRIBUTION' : 'EMPLOYER_CONTRIBUTION', 'CONTRIBUTION', amountMinor,
                // A cent off the fund's own product is explained by the contribution it is a part of.
                { fund: r.fund, baseMinor: base, rateBp: bp, ...(amountMinor === alone ? {} : { togetherBp, togetherMinor }) },
                r.fund === 'WORK_ACCIDENT' ? 'workAccidentMinBp' : 'schedules',
            );
        });
    };
    const employeeShares = contributions('employee');
    const unpaidHealth =
        unpaidBase > 0
            ? line(
                  'employee:HEALTH:unpaid-leave', 'EMPLOYEE_CONTRIBUTION', 'UNPAID_LEAVE_HEALTH', share(unpaidBase, ruleset.unpaidLeaveHealthBp),
                  { fund: 'HEALTH', baseMinor: unpaidBase, rateBp: ruleset.unpaidLeaveHealthBp }, 'unpaidLeaveHealthBp',
              )
            : 0;
    const employerShares = contributions('employer');
    const sicknessHealth =
        sicknessBase > 0
            ? line(
                  'employer:HEALTH:sickness', 'EMPLOYER_CONTRIBUTION', 'SICKNESS_HEALTH', share(sicknessBase, ruleset.healthEmployerBp),
                  { fund: 'HEALTH', baseMinor: sicknessBase, rateBp: ruleset.healthEmployerBp }, 'sicknessHealth',
              )
            : 0;
    const funds: FundAmount[] = rates.map((r, i) => {
        const health = r.fund === 'HEALTH';
        return {
            fund: r.fund,
            // Health is also owed on fund-paid sick days and unpaid leave, each over its own base.
            baseMinor: base + (health ? sicknessBase + unpaidBase : 0),
            employerMinor: employerShares[i] + (health ? sicknessHealth : 0),
            employeeMinor: employeeShares[i] + (health ? unpaidHealth : 0),
        };
    });
    const employeeContributionsMinor = sum(funds.map((f) => f.employeeMinor));
    const employerContributionsMinor = sum(funds.map((f) => f.employerMinor));

    // ─── Tax, net and cost ────────────────────────────────────────────────
    // The days the employer pays for a sickness are insured and not taxed, where the rules say so.
    const untaxedSickPayMinor = ruleset.employerSickPayUntaxed ? employerSickPay : 0;
    const taxableCashMinor = insurableCash - untaxedSickPayMinor + unusedLeave;
    const taxableBenefitsMinor = taxableBenefit + taxOnlyBenefit;
    const typedRelief = total('TAX_RELIEF');
    // The law takes the reduced capacity first and the children from what is left, and neither below nothing.
    let leftMinor = Math.max(0, taxableCashMinor + taxableBenefitsMinor - employeeContributionsMinor - typedRelief);
    const takeRelief = (key: string, code: 'REDUCED_CAPACITY_RELIEF' | 'CHILD_RELIEF', fullMinor: number, operands: PayslipLine['operands'], rule: string) => {
        const amountMinor = Math.min(fullMinor, leftMinor);
        line(key, 'TAX', code, amountMinor, { ...operands, fullMinor, baseMinor: leftMinor }, rule, stated?.statementId ?? null);
        leftMinor -= amountMinor;
        return amountMinor;
    };
    let statedRelief = 0;
    if (stated?.reducedCapacity && ruleset.reducedCapacityReliefMinor !== undefined) {
        statedRelief += takeRelief('relief:capacity', 'REDUCED_CAPACITY_RELIEF', ruleset.reducedCapacityReliefMinor, {}, 'reducedCapacityReliefMinor');
    }
    if (stated && stated.children > 0 && ruleset.childRelief) {
        const childrenMinor = ruleset.childRelief.byChildrenMinor[Math.min(stated.children, 3) - 1];
        const disabledMinor = stated.disabledChildren * ruleset.childRelief.disabledChildMinor;
        statedRelief += takeRelief(
            'relief:children', 'CHILD_RELIEF', childrenMinor + disabledMinor,
            { children: stated.children, childrenMinor, disabledChildren: stated.disabledChildren, disabledMinor }, 'childRelief',
        );
    }
    if (typedRelief > 0 && statedRelief > 0) notices.add('RELIEF_TYPED_AND_STATED');
    const reliefMinor = typedRelief + statedRelief;
    const taxBaseMinor = line(
        'tax-base', 'TAX', 'TAX_BASE',
        Math.max(0, taxableCashMinor + taxableBenefitsMinor - employeeContributionsMinor - reliefMinor),
        { taxableCashMinor, taxableBenefitsMinor, employeeContributionsMinor, reliefMinor, ...(untaxedSickPayMinor > 0 ? { untaxedSickPayMinor } : {}) }, 'incomeTaxBp',
    );
    const incomeTaxMinor = line(
        'income-tax', 'TAX', 'INCOME_TAX', share(taxBaseMinor, ruleset.incomeTaxBp),
        { taxBaseMinor, rateBp: ruleset.incomeTaxBp }, 'incomeTaxBp',
    );
    const untaxedMinor = ruleset.foodVouchers?.untaxedMinor ?? 0;
    const taxedMinor = Math.max(0, vouchersMinor - untaxedMinor);
    const voucherTaxMinor =
        ruleset.foodVouchers && vouchersMinor > 0
            ? line(
                  'voucher-tax', 'TAX', 'VOUCHER_TAX', share(taxedMinor, ruleset.foodVouchers.taxBp),
                  { vouchersMinor, untaxedMinor, taxedMinor, rateBp: ruleset.foodVouchers.taxBp }, 'foodVouchers',
              )
            : 0;
    const netDeductionsMinor = sum(
        of('NET_DEDUCTION').map((c) => line(`component:${c.id}`, 'DEDUCTION', 'NET_DEDUCTION', c.amountMinor, { label: c.label }, null, c.id)),
    );
    const cashGrossMinor = taxableCashMinor + untaxedSickPayMinor + exemptAllowance;
    const netPayMinor = cashGrossMinor - employeeContributionsMinor - incomeTaxMinor - voucherTaxMinor - netDeductionsMinor;
    if (netPayMinor < 0 && options.netMayBeNegative !== true) return isolated('NET_NEGATIVE');
    line('net', 'NET', 'NET_PAY', netPayMinor, {
        cashGrossMinor, employeeContributionsMinor, incomeTaxMinor, ...(voucherTaxMinor > 0 ? { voucherTaxMinor } : {}), netDeductionsMinor,
    });
    const employerCostMinor = line('employer-cost', 'EMPLOYER_COST', 'EMPLOYER_COST', cashGrossMinor + employerContributionsMinor, {
        cashGrossMinor,
        employerContributionsMinor,
    });

    const ownLeaveBase = regular.days >= LEAVE_BASE_WORKED_DAYS;
    return {
        kind: 'CALCULATED',
        figures: {
            engine: payrollEngineOf(ruleset),
            rulesetCode: ruleset.code,
            lines,
            totals: withVoucherTax({
                cashGrossMinor,
                benefitsInKindMinor: taxableBenefitsMinor + vouchersMinor,
                insurableBaseMinor: base,
                employeeContributionsMinor,
                employerContributionsMinor,
                taxBaseMinor,
                incomeTaxMinor,
                netDeductionsMinor,
                netPayMinor,
                employerCostMinor,
            }, ruleset, voucherTaxMinor),
            funds,
            carry: {
                // A month with nothing earned hands on the agreed day.
                dailyGrossMinor: cents(averageDaily ?? agreedDailyOn(segments[segments.length - 1].to)),
                leaveDailyMinor: ownLeaveBase ? cents(exact([salary + allowances], [regular.days])) : input.leaveDailyMinor,
                leaveBaseMonthDays: ownLeaveBase ? monthDays : (input.leaveBaseMonthDays ?? null),
            },
            notices: PAYROLL_NOTICES.filter((n) => notices.has(n)),
        },
    };
}
