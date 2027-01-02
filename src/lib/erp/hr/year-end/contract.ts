/**
 * The vocabulary of the yearly settlement of income tax from employment and
 * its papers (Inflect Business P32.3). Client-safe.
 *
 * A year is the calendar year the pay was PAID in (ЗДДФЛ чл. 11): December's
 * wage paid in January belongs to the next one. Amounts are whole euro cents.
 */

/** Untaxed income the statement and the certificate state apart, by НАП's own codes. */
export const UNTAXED_CODES = ['104', '105', '106', '107', '108', '109', '110', '111'] as const;
export type UntaxedCode = (typeof UNTAXED_CODES)[number];
/** The forms have no code for some untaxed pay (work clothes, a small gift, a travel card): a person says so, and it is not stated. */
export const UNTAXED_SORTS = [...UNTAXED_CODES, 'OTHER'] as const;
export type UntaxedSort = (typeof UNTAXED_SORTS)[number];

/** Who a donation went to, by НАП's codes: 5%, 15% and 50% of the yearly base (чл. 22). */
export const DONATION_CODES = ['01', '02', '03'] as const;
export type DonationCode = (typeof DONATION_CODES)[number];

/** Reliefs taken off the yearly base, in the order the form takes them. */
export const YEAR_RELIEFS = ['capacity', 'insurance', 'lifeHealth', 'retirement', 'donations', 'children', 'disabledChildren'] as const;
export type YearRelief = (typeof YEAR_RELIEFS)[number];

/** Reliefs payroll may have used in advance, month by month. */
export const MONTHLY_RELIEFS = ['capacity', 'insurance', 'lifeHealth', 'children', 'disabledChildren'] as const;
export type MonthlyRelief = (typeof MONTHLY_RELIEFS)[number];
export type MonthlyReliefAmounts = Readonly<Record<MonthlyRelief, number>>;
/** One amount for every relief: a relief added to the list has to be added here too, or this does not compile. */
export const eachRelief = (amount: (relief: MonthlyRelief) => number): MonthlyReliefAmounts => ({
    capacity: amount('capacity'), insurance: amount('insurance'), lifeHealth: amount('lifeHealth'), children: amount('children'), disabledChildren: amount('disabledChildren'),
});
export const NO_MONTHLY_RELIEF: MonthlyReliefAmounts = eachRelief(() => 0);

/** A relief whose amount the law gives: how many, and the day its papers came. */
export interface CountedRelief { readonly count: number; readonly paperOn: string | null }
/** A relief for money the employer withheld from pay. */
export interface AmountRelief { readonly amountMinor: number; readonly paperOn: string | null }

/** A certificate another employer gave the person (чл. 45, ал. 1), for income with code 101. */
export interface OtherEmployer {
    readonly employerId: string;
    readonly name: string;
    readonly taxableMinor: number;
    readonly contributionsMinor: number;
    readonly abroadMinor: number;
    readonly taxMinor: number;
    /** What that employer used in advance, as its certificate says. */
    readonly capacityMinor: number;
    readonly insuranceMinor: number;
    readonly lifeHealthMinor: number;
    readonly reference: string;
}

/** What a person types: statements of the employee, papers and choices nothing else says. */
export interface YearFacts {
    readonly firstName: string;
    readonly middleName: string;
    readonly familyName: string;
    /** The employee's own written statement about 31 December (чл. 45, ал. 2; чл. 49, ал. 1). */
    readonly mainEmployer: boolean;
    readonly statementReference: string;
    /** No public debts, or a yearly return will be filed (чл. 49, ал. 4, т. 9). */
    readonly debts: 'NONE' | 'WILL_FILE_RETURN' | null;
    readonly debtsPaperOn: string | null;
    readonly capacity: { readonly paperOn: string | null } | null;
    readonly insurance: AmountRelief | null;
    readonly lifeHealth: AmountRelief | null;
    readonly retirement: AmountRelief | null;
    readonly donations: { readonly amounts: Readonly<Record<DonationCode, number>>; readonly paperOn: string | null } | null;
    readonly children: CountedRelief | null;
    readonly disabledChildren: CountedRelief | null;
    readonly otherEmployers: readonly OtherEmployer[];
    /** Untaxed payments payroll holds without a code, sorted by a person. */
    readonly untaxed: readonly { readonly code: UntaxedSort; readonly amountMinor: number }[];
    /** Reliefs payroll holds as an amount alone, sorted by a person. */
    readonly typedReliefs: MonthlyReliefAmounts | null;
    /** The employer's sick pay: payroll taxed it, and чл. 24, ал. 2, т. 14 exempts it. */
    readonly sickPay: 'TAXED' | 'EXEMPT' | null;
    /** No form in euro says how the difference is rounded. */
    readonly rounding: 'WHOLE_EURO' | 'EXACT' | null;
}

/** What the approved payslips of one year gave one person. */
export interface PayrollYear {
    readonly taxableMinor: number;
    readonly contributionsMinor: number;
    readonly taxMinor: number;
    /** In `taxableMinor`. */
    readonly sickPayMinor: number;
    /** The employer's sick pay of months whose rules left it out of the tax already. */
    readonly untaxedSickPayMinor: number;
    /** Paid in cash and neither insured nor taxed. */
    readonly exemptMinor: number;
    /** Food vouchers up to the untaxed amount. */
    readonly vouchersMinor: number;
    readonly reliefs: MonthlyReliefAmounts;
    /** Reliefs typed as an amount: payroll does not know which. */
    readonly typedReliefMinor: number;
}

export interface IncomeRow {
    readonly employerId: string;
    readonly name: string;
    readonly taxableMinor: number;
    readonly contributionsMinor: number;
    readonly abroadMinor: number;
    readonly taxMinor: number;
    readonly capacityMinor: number;
    readonly insuranceMinor: number;
    readonly lifeHealthMinor: number;
}

export interface SettledYear {
    readonly baseMinor: number;
    readonly reliefs: Readonly<Record<Exclude<YearRelief, 'donations'>, number>>;
    readonly donations: Readonly<Record<DonationCode, number>>;
    readonly reducedBaseMinor: number;
    readonly taxMinor: number;
    /** The year's tax less what was withheld, rounded as chosen. Negative is owed to the person. */
    readonly differenceMinor: number;
}

export interface YearPerson {
    readonly firstName: string;
    readonly middleName: string;
    readonly familyName: string;
    /** 0 for an ЕГН, 1 for a ЛНЧ or a service number. */
    readonly identType: 0 | 1;
    readonly identifier: string;
}

/** What a settlement says, and all its papers say. */
export interface YearFigures {
    readonly person: YearPerson;
    readonly mainEmployer: boolean;
    /** Code 101, the employer's own first. */
    readonly incomes: readonly IncomeRow[];
    readonly untaxed: readonly { readonly code: UntaxedCode; readonly amountMinor: number }[];
    /** Used in advance by this employer. */
    readonly monthly: MonthlyReliefAmounts;
    /** Withheld for donations by an employer who does not settle. */
    readonly donationsWithheld: Readonly<Record<DonationCode, number>>;
    /** Null where the employer is not the main one: it settles nothing. */
    readonly settled: SettledYear | null;
    readonly withheldMinor: number;
    readonly payroll: PayrollYear;
}

/** What makes a settlement impossible until somebody puts it right. */
export const YEAR_BLOCKERS = [
    'YEAR_NOT_OVER',
    'RUN_WAITING',
    'LEFT_OUT_OF_PAYROLL',
    'MONTHS_NOT_IN_PAYROLL',
    'PAID_AND_TAXED_IN_DIFFERENT_YEARS',
    'NOTHING_PAID',
    'TAKEN_BACK_MORE_THAN_PAID',
    'EMPLOYER_ID_MISSING',
    'IDENTIFIER_MISSING',
    'NAME_DIFFERS',
    'NOT_EMPLOYED_AT_YEAR_END',
    'ONLY_MAIN_EMPLOYER_SETTLES',
    'RELIEF_PAPER_MISSING',
    'RELIEF_PAPER_OUTSIDE_TERM',
    'DEBTS_STATEMENT_MISSING',
    'OTHER_EMPLOYER_IS_THIS_ONE',
    'UNTAXED_NOT_SORTED',
    'TYPED_RELIEF_NOT_SORTED',
    'SICK_PAY_NOT_DECIDED',
    'ROUNDING_NOT_CHOSEN',
] as const;
export type YearBlocker = (typeof YEAR_BLOCKERS)[number];

/** What an approver accepts by name. */
export const YEAR_WARNINGS = [
    'AFTER_31_JANUARY',
    'RUN_NOT_POSTED',
    'DECEMBER_NOT_IN_PAYROLL',
    'RELIEF_LIMITED',
    'MONTHLY_RELIEF_TAKEN_BACK',
    'SICK_PAY_EXEMPTED',
    'SICK_PAY_TAXED',
    'UNTAXED_NOT_STATED',
    'ROUNDING_NOT_CONFIRMED',
    'DIFFERENCE_ALREADY_SETTLED',
] as const;
export type YearWarning = (typeof YEAR_WARNINGS)[number];

/** `about` names a relief, never a person or an amount. */
export interface YearFinding { readonly code: YearBlocker | YearWarning; readonly severity: 'BLOCKER' | 'WARNING'; readonly about?: YearRelief | 'debts' }

export const YEAR_DISCARD_CODES = ['SOURCE_CHANGED', 'FACTS_WRONG', 'OTHER'] as const;
export type YearDiscardCode = (typeof YEAR_DISCARD_CODES)[number];

export type YearRecordStatus = 'PREPARED' | 'APPROVED' | 'DISCARDED';

/** What keeps the year's statement from being prepared, by person. */
export const STATEMENT_BLOCKERS = ['NOT_SETTLED', 'SETTLEMENT_OUTDATED', 'DIFFERENCE_NOT_RECORDED', 'MOVED_BEYOND_DIFFERENCE'] as const;
export type StatementBlocker = (typeof STATEMENT_BLOCKERS)[number];
export const STATEMENT_WARNINGS = ['FORM_NOT_CONFIRMED', 'AFTER_28_FEBRUARY', 'AFTER_30_SEPTEMBER', 'SECOND_FILING_NEEDED'] as const;
export type StatementWarning = (typeof STATEMENT_WARNINGS)[number];

export const sumOf = (amounts: Readonly<Record<string, number>>): number => Object.values(amounts).reduce((n, a) => n + a, 0);
