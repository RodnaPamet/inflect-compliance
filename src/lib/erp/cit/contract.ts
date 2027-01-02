/**
 * The words and shapes of a year's corporate tax (Inflect Business P19).
 * Client-safe: a screen and the usecases read the same ones.
 *
 * Every figure is minor units as decimal text (`"1010000"` is 10,100.00), in
 * the currency of the tax year: euro from 2026, leva before it. What a person
 * types is decimal text (`"10100.00"`).
 */
import type { FilingFinding } from '../filing/contract';

export const CIT_ENTRY_KINDS = ['ADJUSTMENT', 'LOSS', 'ADVANCE', 'EXPENSE_TAX'] as const;
export type CitEntryKind = (typeof CIT_ENTRY_KINDS)[number];

export const CIT_ACTIVITIES = ['ACTIVE', 'NONE'] as const;
export type CitActivity = (typeof CIT_ACTIVITIES)[number];

/** Whether the right to carry losses was chosen in the first profitable year after them. */
export const CIT_LOSS_ELECTIONS = ['ELECTED', 'NOT_ELECTED'] as const;
export type CitLossElection = (typeof CIT_LOSS_ELECTIONS)[number];

export const CIT_ADVANCE_REGIMES = ['NONE', 'QUARTERLY', 'MONTHLY'] as const;
export type CitAdvanceRegime = (typeof CIT_ADVANCE_REGIMES)[number];

/** What the company asks for when it paid too much: a refund, or an offset. */
export const CIT_OVERPAID_USES = ['REFUND', 'OFFSET'] as const;
export type CitOverpaidUse = (typeof CIT_OVERPAID_USES)[number];

export interface CitDonations {
    /** Given to the recipients of чл. 31(1), (2) and (3), limited to 10%, 50% and 15% of the accounting profit. */
    readonly limit10: string;
    readonly limit50: string;
    readonly limit15: string;
    /** Given to anybody else: refused whole. */
    readonly outside: string;
}

export interface CitInterestInputs {
    /** Interest expense within чл. 43: bank loans and leases are left out unless with a related person. */
    readonly scopedExpense: string;
    /** All interest expense and all interest income of the year. */
    readonly allExpense: string;
    readonly allIncome: string;
    readonly debtOpening: string;
    readonly debtClosing: string;
    /** Equity may be negative. */
    readonly equityOpening: string;
    readonly equityClosing: string;
    /** Every cost of borrowing, for чл. 43а, and the taxable interest income against it. */
    readonly borrowingCosts: string;
    readonly borrowingIncome: string;
}

export interface CitNextYear {
    /** Net sales of the year before the tax year: they decide next year's regime. */
    readonly netSales: string;
    readonly forecastProfit: string;
    readonly formedInYear: number | null;
    /** A company that owes none may choose quarterly advances (чл. 83(3)). */
    readonly choosesQuarterly: boolean;
}

/** What a person states about the year. A field left null was not stated. */
export interface CitFacts {
    readonly activity: CitActivity;
    readonly lossElection: CitLossElection | null;
    /** How the company paid advances in the tax year itself. */
    readonly advanceRegime: CitAdvanceRegime | null;
    /** The advances determined for the year; the ones stated as made when null. */
    readonly advancesDetermined: string | null;
    readonly overpaidUse: CitOverpaidUse | null;
    readonly donations: CitDonations | null;
    readonly interest: CitInterestInputs | null;
    readonly nextYear: CitNextYear | null;
}

export const CIT_DONATION_FIELDS = ['limit10', 'limit50', 'limit15', 'outside'] as const satisfies ReadonlyArray<keyof CitDonations>;
export const CIT_INTEREST_FIELDS = [
    'scopedExpense', 'allExpense', 'allIncome', 'debtOpening', 'debtClosing', 'equityOpening', 'equityClosing', 'borrowingCosts', 'borrowingIncome',
] as const satisfies ReadonlyArray<keyof CitInterestInputs>;

/** Where an amount on a row came from. `about` is an account, an asset figure or a rule, never a person. */
export interface CitRowSource {
    readonly kind: 'LEDGER' | 'ASSETS' | 'ENTRY' | 'FACTS' | 'RULE';
    readonly about: string;
    readonly amountMinor: string;
    /** The stated entry the amount is from. */
    readonly entryId?: string;
}

export type CitColumn = 'HEAD' | 'INCREASE' | 'DECREASE' | 'TAIL';

export interface CitRow {
    readonly code: string;
    /** The row's number on the form year named by the content. */
    readonly number: string;
    readonly label: string;
    readonly article: string | null;
    readonly column: CitColumn;
    readonly parent: string | null;
    readonly amountMinor: string;
    readonly sources: readonly CitRowSource[];
}

export interface CitLossUse {
    readonly year: number;
    readonly openingMinor: string;
    readonly usedMinor: string;
    readonly leftMinor: string;
    /** The last tax year the rest may be used in; null when nothing is left or the right was lost. */
    readonly lastYear: number | null;
    readonly state: 'CARRIED' | 'USED_UP' | 'EXPIRED' | 'RIGHT_LOST' | 'ARISING';
}

export interface CitLossPlan {
    /** The positive result losses may be taken from. */
    readonly baseMinor: string;
    /** The most this year's rules let it be reduced by. */
    readonly capMinor: string;
    readonly deductedMinor: string;
    readonly years: readonly CitLossUse[];
}

export interface CitInstalment {
    /** A month `01`..`12`, or a quarter `Q1`..`Q3`. */
    readonly part: string;
    readonly nominalDay: string;
    readonly dueDay: string;
    readonly amountMinor: string;
}

export interface CitNextAdvances {
    readonly year: number;
    readonly regime: CitAdvanceRegime;
    readonly why: 'NET_SALES' | 'NEW_COMPANY' | 'CHOSEN';
    readonly declareFrom: string;
    readonly declareBy: string;
    readonly changeBy: string;
    readonly instalments: readonly CitInstalment[];
}

/** Whether the year's advances were too low (чл. 89), and on how much interest runs. */
export interface CitAdvanceCheck {
    readonly regime: 'MONTHLY' | 'QUARTERLY';
    readonly taxMinor: string;
    readonly determinedMinor: string;
    /** Below zero or zero: no interest. */
    readonly excessMinor: string;
    readonly interestFrom: string;
    readonly interestTo: string;
    readonly interestDays: number;
}

/** One kind of expense taxed on its own, and its tax. */
export interface CitExpenseTaxLine {
    readonly kind: 'REPRESENTATION' | 'SOCIAL_IN_KIND' | 'PRIVATE_USE';
    readonly article: string;
    readonly spentMinor: string;
    readonly lessMinor: string;
    readonly baseMinor: string;
    readonly rateBp: number;
    readonly taxMinor: string;
    readonly entryIds: readonly string[];
}

export interface CitExpenseTaxes { readonly lines: readonly CitExpenseTaxLine[]; readonly totalMinor: string }

export interface CitComputation {
    readonly rows: readonly CitRow[];
    readonly accountingResultMinor: string;
    readonly resultBeforeLossesMinor: string;
    readonly taxResultMinor: string;
    readonly taxDueMinor: string;
    readonly advancesMinor: string;
    /** Above zero is to be paid, below zero was overpaid. */
    readonly balanceMinor: string;
    readonly losses: CitLossPlan;
    readonly advanceCheck: CitAdvanceCheck | null;
    readonly nextAdvances: CitNextAdvances | null;
    /** Null in a schedule frozen before they were kept here. */
    readonly expenseTaxes: CitExpenseTaxes | null;
    readonly findings: readonly FilingFinding[];
}

/** How far the year is closed: every month locked, or December frozen and still open to its closing entries. */
export type CitBasis = 'PROVISIONAL' | 'LOCKED';

/** What the closed year says beside the computation. */
export interface CitCloseFacts {
    readonly basis: CitBasis;
    /** The last month of the year whose figures were frozen, usually December; null for a year with no entry at all. */
    readonly frozen: { readonly periodCode: string; readonly closeRunId: string; readonly frozenHash: string; readonly resultBeforeTaxMinor: string } | null;
    /** Current corporate tax on the ledger through the close's own entries: what the return's tax is compared with. */
    readonly bookedTaxMinor: string;
    /** Deferred tax the same entries booked, an expense positive. It is no part of what the return owes. */
    readonly deferredTaxMinor: string;
    readonly approvedStatements: { readonly setId: string; readonly contentHash: string } | null;
    /** The national statistics' number of the year's activity report, which is filed first. Missing in a schedule frozen before it was asked for. */
    readonly activityReport?: CitActivityReport | null;
}

export interface CitActivityReport {
    readonly reportId: string;
    readonly incomingNumber: string;
    readonly filedOn: string;
    /** The statements moved after it was filed, and nobody corrected it or said that it stands. */
    readonly toCorrect: boolean;
}

export const CIT_CONTENT_CONTRACT = 'inflect-cit-schedule/2';
/** What a schedule frozen before P35 says it is: the same without the taxes on expenses and the statistics number. */
export const CIT_CONTENT_CONTRACT_1 = 'inflect-cit-schedule/1';

/** What an approved packet of the year states. */
export interface CitContent {
    readonly contract: typeof CIT_CONTENT_CONTRACT | typeof CIT_CONTENT_CONTRACT_1;
    readonly document: 'WORKING_SCHEDULE';
    readonly notice: string;
    readonly noticeBg: string;
    readonly bookCode: string;
    readonly entity: string;
    readonly taxYear: number;
    readonly currency: string;
    readonly form: { readonly number: '1010'; readonly year: number; readonly published: boolean; readonly rowNumbersOf: number; readonly xmlLayoutOf?: number };
    readonly ruleset: string;
    readonly close: CitCloseFacts;
    readonly computation: Omit<CitComputation, 'findings'>;
    /** Parts of the return this schedule does not hold. */
    readonly notIncluded: readonly string[];
}

const BLOCKERS = [
    'CIT_FACTS_MISSING', 'CIT_ACTIVITY_CONTRADICTED', 'CIT_LOSS_ELECTION_MISSING', 'CIT_CREDIT_ABOVE_TAX', 'CIT_REDUCTION_ABOVE_TAX',
    'CIT_RESULT_NOT_FROZEN', 'CIT_BOOKED_TAX_DIFFERS', 'CIT_TAX_DEPRECIATION_DUE', 'CIT_ACTIVITY_REPORT_NOT_FILED', 'CIT_ACTIVITY_REPORT_TO_CORRECT',
] as const;
const WARNINGS = [
    'CIT_NO_RETURN_NEEDED', 'CIT_INTEREST_NOT_STATED', 'CIT_INTEREST_BOTH_RULES', 'CIT_LOSS_EXPIRED', 'CIT_LOSS_RIGHT_LOST', 'CIT_LOSSES_CHANGE_RULES',
    'CIT_LOSS_DIFFERS_FROM_PRIOR', 'CIT_ANNEX_NEEDED', 'CIT_ROW_TO_CONFIRM', 'CIT_ADVANCE_REGIME_MISSING', 'CIT_ADVANCES_NOT_STATED', 'CIT_ADVANCE_INTEREST',
    'CIT_OVERPAID_USE_MISSING', 'CIT_DEFERRED_TAX', 'CIT_TAX_LEFT_OUT', 'CIT_OPENING_RESULT', 'CIT_DEPRECIATION_OUTSIDE_REGISTER', 'CIT_DISPOSAL_MONTH_CHARGED',
    'CIT_TAX_PLAN_GOES_ON', 'CIT_CAR_RATE', 'CIT_STATEMENTS_NOT_APPROVED', 'CIT_STATEMENTS_TO_CORRECT', 'CIT_FORM_NOT_PUBLISHED', 'CIT_PROFILE_MISSING',
    'CIT_REFUND_ACCOUNT_MISSING',
] as const;

export type CitFindingCode = (typeof BLOCKERS)[number] | (typeof WARNINGS)[number];
export const CIT_FINDING_CODES: readonly CitFindingCode[] = [...BLOCKERS, ...WARNINGS];

/** A finding with the severity its code always carries. */
export function citFinding(code: CitFindingCode, about: { subject?: string; values?: Record<string, string> } = {}): FilingFinding {
    return { code, severity: (BLOCKERS as readonly string[]).includes(code) ? 'BLOCKER' : 'WARNING', ...about };
}

const FACT_AMOUNT = /^(0|[1-9][0-9]{0,12})(\.[0-9]{1,2})?$/;

/** The most an entry's money column holds. A year's tax figure is no ledger line, so the line's own limit does not bind it. */
export const CIT_ENTRY_MAX_MINOR = 2_147_483_647;

/** An amount a person enters, in minor units, or null: above zero, or zero where a zero answers the row. */
export function entryMinor(text: unknown, zeroAnswers = false): number | null {
    const minor = factMinor(text);
    if (minor === null || BigInt(minor) > BigInt(CIT_ENTRY_MAX_MINOR) || (minor === '0' && !zeroAnswers)) return null;
    return Number(minor);
}

/** An amount a person states, as minor-unit text, or null. Zero is an answer; equity alone may be negative. */
export function factMinor(text: unknown, signed = false): string | null {
    if (typeof text !== 'string') return null;
    const negative = signed && text.startsWith('-');
    const bare = negative ? text.slice(1) : text;
    if (!FACT_AMOUNT.test(bare)) return null;
    const [whole, frac = ''] = bare.split('.');
    const minor = BigInt(whole) * BigInt(100) + BigInt((frac + '00').slice(0, 2));
    return (negative ? -minor : minor).toString();
}
