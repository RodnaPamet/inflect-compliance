/**
 * The payroll calculation's vocabulary (Inflect Business P23).
 *
 * Everything the engine reads is in `PayrollInput`, and everything it says is
 * in `PayslipFigures`. A run stores both, so any payslip can be reproduced
 * from what was frozen, whatever the contracts, the attendance or the rules
 * say later. Amounts are whole euro cents and rates are hundredths of a
 * percent (8.22% is 822): no floating point enters a wage.
 */

/**
 * The calculations this build can make, oldest first. Each rule set names the
 * one its months are worked out with, so a December 2026 correction made in
 * 2027 still runs the calculation December was paid by, and proves the same.
 * `/2` (from January 2027) adds the reliefs an employee states to the employer,
 * food vouchers and the minimum-wage check (P29). `/3` pays overtime by the day
 * it fell on and holds leave pay to the ordinance (P32.3).
 */
export const PAYROLL_ENGINES = ['payroll-engine/1', 'payroll-engine/2', 'payroll-engine/3'] as const;
export type PayrollEngine = (typeof PAYROLL_ENGINES)[number];

export type LabourCategory = 'I' | 'II' | 'III';
/** Born before 1 January 1960 pays no universal pension fund contribution. */
export type PensionCohort = 'BORN_BEFORE_1960' | 'BORN_FROM_1960';
/** Anything but STANDARD is worked out by a specialist, never by this engine. */
export type PayrollWorkerKind = 'STANDARD' | 'PENSIONER' | 'SPECIALIST';

export const PAYROLL_FUNDS = [
    'PENSIONS',
    'SICKNESS_MATERNITY',
    'UNEMPLOYMENT',
    'WORK_ACCIDENT',
    'UNIVERSAL_PENSION',
    'PROFESSIONAL_PENSION',
    'HEALTH',
] as const;
export type PayrollFund = (typeof PAYROLL_FUNDS)[number];

export interface FundRate {
    readonly fund: PayrollFund;
    readonly employerBp: number;
    readonly employeeBp: number;
}

export interface RuleSource {
    /** Which rule the source supports: a key of the rule set. */
    readonly rule: string;
    readonly citation: string;
    /** Host and path, with no scheme: this code reaches nothing. A screen links it over https. */
    readonly url: string;
}

/** Monthly reliefs for children, stated to one employer (ЗДДФЛ чл. 22г1). */
export interface ChildReliefRules {
    /** For one, two, and three or more children under age. */
    readonly byChildrenMinor: readonly [number, number, number];
    /** For each child with a disability of 50% or more, beside the amount above. */
    readonly disabledChildMinor: number;
}

/** Electronic food vouchers in one month (ЗДДФЛ чл. 24, 38 and 46; ЗКПО чл. 209а). */
export interface FoodVoucherRules {
    /** Untaxed up to here. */
    readonly untaxedMinor: number;
    /** What one person may be given in a month. Above it these rules say nothing. */
    readonly maximumMinor: number;
    /** The final tax on the part above the untaxed amount. */
    readonly taxBp: number;
}

/** The national rules of some service months. Employer-specific values are in the profile. */
export interface PayrollRuleset {
    readonly code: string;
    /** The calculation these months are worked out with; absent is the first. */
    readonly engine?: PayrollEngine;
    /** Service months, `YYYY-MM`, both included. */
    readonly validFrom: string;
    readonly validTo: string;
    readonly currency: 'EUR';
    readonly minimumWageMinor: number;
    /** The minimum for an hour, for pay agreed by the hour. */
    readonly minimumHourlyMinor?: number;
    readonly maximumBaseMinor: number;
    /** The self-insured minimum, the base of the employer's health contribution during sickness. */
    readonly selfInsuredMinimumMinor: number;
    readonly incomeTaxBp: number;
    readonly employerSickDays: number;
    readonly employerSickPayBp: number;
    readonly healthEmployerBp: number;
    readonly healthEmployeeBp: number;
    /** Employee-paid health contribution in unpaid leave, over half the self-insured minimum. */
    readonly unpaidLeaveHealthBp: number;
    /** `<category>:<cohort>`; an absent key has no approved schedule, and isolates the person. */
    readonly schedules: Readonly<Record<string, readonly FundRate[]>>;
    /**
     * The funds that are one contribution in law: worked out at their combined
     * rate and rounded once for each side, then divided among the funds.
     */
    readonly roundedTogether: readonly PayrollFund[];
    /** For a working day. */
    readonly minimumOvertimeBp: number;
    /** For a day of weekly rest (КТ чл. 262, ал. 1, т. 2). Absent where the time does not say which day it was. */
    readonly minimumRestDayOvertimeBp?: number;
    /** What the employer pays for the first days of a sickness is insured and not taxed. Left out: it is taxed. */
    readonly employerSickPayUntaxed?: true;
    readonly minimumHolidayBp: number;
    /** Thousandths of a cent per night hour: 93030 is 93.03 cents. */
    readonly minimumNightPerHourMilli: number;
    /** The lowest and highest accident rate an employer's activity may carry. */
    readonly workAccidentMinBp: number;
    readonly workAccidentMaxBp: number;
    /** The accident rate of each two-digit division of КИД-2025. Absent, an employer's own rate is held to the range alone. */
    readonly accidentBpByDivision?: Readonly<Record<string, number>>;
    readonly childRelief?: ChildReliefRules;
    /** For a person with a reduced working capacity of 50% or more, a month (ЗДДФЛ чл. 18). */
    readonly reducedCapacityReliefMinor?: number;
    readonly foodVouchers?: FoodVoucherRules;
    readonly rounding: 'HALF_UP_CENT/1';
    readonly sources: readonly RuleSource[];
}

/** One employer's approved values: its activity, its accident rate and its floors. */
export interface PayrollEmployerProfile {
    readonly economicActivityCode: string;
    readonly workAccidentBp: number;
    /** Floors for occupational groups 1 to 9, for a full month, in cents. */
    readonly occupationFloorsMinor: Readonly<Record<string, number>>;
    readonly overtimeBp: number;
    readonly holidayBp: number;
    readonly nightPerHourMilli: number;
}

/**
 * What a recorded pay component does. Cash or not, insurable or not, taxable
 * or not is the kind's, so nobody chooses it per person.
 */
export const PAY_COMPONENT_KINDS = [
    'PERMANENT_ALLOWANCE', // cash, insurable, taxable, prorated with the salary
    'BONUS', // cash, insurable, taxable
    'TAXABLE_BENEFIT', // in kind: insurable and taxable, never paid out
    'TAX_ONLY_BENEFIT', // in kind: taxable, not insurable, never paid out
    'EXEMPT_ALLOWANCE', // cash, neither insurable nor taxable
    'NET_DEDUCTION', // taken from net pay, owed to somebody else
    'TAX_RELIEF', // lowers the tax base
    'INSURABLE_ELSEWHERE', // another employer's insurable income: lowers the room under the ceiling
    'FOOD_VOUCHER', // in kind: not insurable, taxed by itself above a monthly amount, never paid out
] as const;
export type PayComponentKind = (typeof PAY_COMPONENT_KINDS)[number];

export interface PayComponentInput {
    readonly id: string;
    readonly kind: PayComponentKind;
    readonly label: string;
    readonly amountMinor: number;
}

/** A part of the month under one contract version. */
export interface ContractSegment {
    readonly contractVersionId: string;
    readonly from: string;
    readonly to: string;
    readonly salaryMinor: number;
    /** The contract's currency; absent means EUR, and anything else isolates the person. */
    readonly currency?: string;
    readonly dailyMinutes: number;
    /** Scheduled working days inside the segment, public holidays excluded. */
    readonly scheduledDays: number;
    /** Scheduled days inside the segment on which no salary is earned (any absence). */
    readonly absentDays: number;
}

/** The approved month, by pay code, exactly as attendance handed it over. */
export type ApprovedTime = Readonly<Record<string, { readonly minutes: number; readonly days: number }>>;

export interface SicknessEpisodeInput {
    readonly absenceIds: readonly string[];
    /** The first day of the unbroken episode, which may be in an earlier month. */
    readonly onsetOn: string;
    /** Employer-paid days (the first two scheduled ones) that fall in this month. */
    readonly employerDays: number;
    /** Scheduled days of the episode in this month after the employer-paid ones. */
    readonly fundDays: number;
    /** The onset month's average daily gross when the onset is in an earlier month; null when unknown. */
    readonly onsetMonthDailyGrossMinor: number | null;
    /**
     * What was agreed for that earlier month: sick pay is never measured by
     * less than its day (Social Insurance Code art. 40(5)). Null or absent when
     * the onset is in this month, or when it is not known.
     */
    readonly onsetMonthAgreed?: AgreedMonth | null;
}

/** The pay agreed for one whole month. */
export interface AgreedMonth {
    /** The salary in force on the onset day and that month's permanent allowances. */
    readonly monthlyMinor: number;
    /** That month's scheduled working days. */
    readonly scheduledDays: number;
}

/**
 * What an employee stated to the employer for the month: how many, never who.
 * A child with a disability counts among the children too.
 */
export interface StatedReliefs {
    readonly statementId: string;
    readonly children: number;
    readonly disabledChildren: number;
    readonly reducedCapacity: boolean;
}

export interface PayrollInput {
    readonly engine: PayrollEngine;
    readonly employmentId: string;
    readonly periodCode: string;
    readonly worker: {
        readonly kind: PayrollWorkerKind;
        readonly category: LabourCategory;
        readonly cohort: PensionCohort;
        /** First digit of the occupation code. */
        readonly occupationGroup: string;
        readonly payTermsId: string;
    };
    /** Scheduled working days of the whole month on the person's schedule. */
    readonly monthScheduledDays: number;
    readonly segments: readonly ContractSegment[];
    readonly time: ApprovedTime;
    readonly sickness: readonly SicknessEpisodeInput[];
    readonly components: readonly PayComponentInput[];
    /** The daily base of paid leave from the last month that has one; null uses this month's agreed pay. */
    readonly leaveDailyMinor: number | null;
    /**
     * The scheduled working days of the month `leaveDailyMinor` was worked out
     * in (`carry.leaveBaseMonthDays`). With it, the base is adjusted to this
     * month's working days, so leave never pays a monthly salary short.
     */
    readonly leaveBaseMonthDays?: number | null;
    /**
     * The scheduled working days of the whole calendar year. Where no month
     * gives a leave base, the agreed pay is divided by their monthly average
     * (НСОРЗ чл. 18, ал. 1). Only for a calculation that reads it.
     */
    readonly yearScheduledDays?: number;
    /** Working days of leave paid out because the employment ended in this month. */
    readonly unusedLeaveDays: number;
    /**
     * The person has another employment with this employer in the month. The
     * maximum and minimum insurable income are the person's, not the
     * contract's, so each is left to a specialist until somebody records what
     * the other one insures.
     */
    readonly secondEmployment?: boolean;
    /** Only where the month's rules give reliefs: what was stated, or null when nothing was. */
    readonly reliefs?: StatedReliefs | null;
}

export type PayslipSection =
    | 'EARNINGS'
    | 'INSURANCE_BASE'
    | 'EMPLOYEE_CONTRIBUTION'
    | 'EMPLOYER_CONTRIBUTION'
    | 'TAX'
    | 'DEDUCTION'
    | 'NET'
    | 'EMPLOYER_COST';

/** One explained step: the code names the rule, the operands are what it read. */
export interface PayslipLine {
    readonly key: string;
    readonly section: PayslipSection;
    readonly code: string;
    readonly amountMinor: number;
    /** Named source values, shown beside the step; `…Minor` are cents, `…Bp` rates. */
    readonly operands: Readonly<Record<string, number | string>>;
    readonly rule: string | null;
    readonly sourceId: string | null;
}

export interface PayslipTotals {
    readonly cashGrossMinor: number;
    readonly benefitsInKindMinor: number;
    readonly insurableBaseMinor: number;
    readonly employeeContributionsMinor: number;
    readonly employerContributionsMinor: number;
    readonly taxBaseMinor: number;
    readonly incomeTaxMinor: number;
    /** The final tax on food vouchers. Absent in a month whose rules have none, so an older payslip reads as it did. */
    readonly voucherTaxMinor?: number;
    readonly netDeductionsMinor: number;
    readonly netPayMinor: number;
    readonly employerCostMinor: number;
}

export interface FundAmount {
    readonly fund: PayrollFund;
    readonly baseMinor: number;
    readonly employerMinor: number;
    readonly employeeMinor: number;
}

export interface PayslipFigures {
    readonly engine: PayrollEngine;
    readonly rulesetCode: string;
    readonly lines: readonly PayslipLine[];
    readonly totals: PayslipTotals;
    readonly funds: readonly FundAmount[];
    /** What a later month reads: the average daily gross and the leave base. */
    readonly carry: {
        readonly dailyGrossMinor: number | null;
        readonly leaveDailyMinor: number | null;
        /** The scheduled days of the month `leaveDailyMinor` comes from. */
        readonly leaveBaseMonthDays?: number | null;
    };
    /** Points a specialist should look at that do not stop the calculation. */
    readonly notices: readonly string[];
}

/** Why a person is left out of the run for a specialist. */
export const PAYROLL_ISOLATIONS = [
    'WORKER_KIND_UNSUPPORTED',
    'PAY_TERMS_MISSING',
    'NO_SCHEDULE_FOR_CATEGORY',
    'OCCUPATION_FLOOR_MISSING',
    'SALARY_MISSING',
    'CURRENCY_UNSUPPORTED',
    'CONTRACT_NOT_IN_FORCE',
    'SECOND_EMPLOYMENT',
    'SEGMENT_DAYS_UNRECONCILED',
    'TIME_MISSING',
    'TIME_NOT_EXPLAINED',
    'TIME_CODE_UNKNOWN',
    'SICKNESS_DAYS_UNRECONCILED',
    'SICKNESS_ONSET_MONTH_UNKNOWN',
    'NET_NEGATIVE',
    'PAY_BELOW_MINIMUM',
    'COMPONENT_NOT_IN_RULES',
    'FOOD_VOUCHERS_ABOVE_LIMIT',
    'SECOND_EMPLOYMENT_RELIEFS',
    'INPUT_INVALID',
] as const;
export type PayrollIsolation = (typeof PAYROLL_ISOLATIONS)[number];

export type PayrollOutcome =
    | { readonly kind: 'CALCULATED'; readonly figures: PayslipFigures }
    | { readonly kind: 'ISOLATED'; readonly isolation: PayrollIsolation };

/** What a payslip changes against everything already approved for the same month. */
export interface PayslipDelta {
    readonly previous: PayslipTotals;
    readonly difference: PayslipTotals;
    readonly funds: readonly FundAmount[];
}

export const PAYROLL_LIABILITIES = [
    'NET_PAY',
    'INCOME_TAX',
    'STATE_INSURANCE',
    'SUPPLEMENTARY_PENSION',
    'PROFESSIONAL_PENSION',
    'HEALTH_INSURANCE',
    'NET_DEDUCTIONS',
    'VOUCHER_TAX',
] as const;
export type PayrollLiability = (typeof PAYROLL_LIABILITIES)[number];
