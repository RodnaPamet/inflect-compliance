/**
 * The words payroll's declarations are described in (Inflect Business P24).
 * Pure and client-safe.
 *
 * НАП's declaration 1 states one person's insurable income, days and rates for
 * the month the work was done in. Declaration 6 states what the employer owes,
 * one column per kind of payment. НОИ's certificates are their own service and
 * share only the way an attempt to file is followed.
 *
 * @module lib/erp/declarations/contract
 */
import type { PayrollLiability } from '@/lib/erp/payroll/types';

export const DECLARATION_KINDS = ['CONTRIBUTIONS', 'TAX'] as const;
export type DeclarationKind = (typeof DECLARATION_KINDS)[number];

export const DECLARATION_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'DISCARDED'] as const;
export type DeclarationStatus = (typeof DECLARATION_STATUSES)[number];
export const DECLARATION_OUTCOMES = ['ACCEPTED', 'PARTLY_ACCEPTED', 'REJECTED'] as const;
export type DeclarationOutcome = (typeof DECLARATION_OUTCOMES)[number];
export const DECLARATION_DISCARD_CODES = ['PREPARED_IN_ERROR', 'SOURCE_CHANGED', 'RESULT_REFUSED', 'NOT_SUBMITTED'] as const;
export type DeclarationDiscardCode = (typeof DECLARATION_DISCARD_CODES)[number];

/** What an increase after the 25th is: this month's pay found late, or income added since. */
export const INCREASE_BASES = ['PAY_FOR_MONTH', 'ADDITIONAL_INCOME'] as const;
export type IncreaseBasis = (typeof INCREASE_BASES)[number];

export const RECORD_CODES = ['INITIAL', 'CORRECTION', 'DELETION'] as const;
export type RecordCode = (typeof RECORD_CODES)[number];
export const COLUMN_CODES = ['REGULAR', 'CORRECTION'] as const;
export type ColumnCode = (typeof COLUMN_CODES)[number];
/**
 * Declaration 6's own codes: pay for the month, income added after the 25th,
 * tax withheld. The layout of 2013 lists 1 to 6 and 9 only; 7 and 8 came later
 * and stand in the code table of НАП's own program (August 2026).
 */
export const PAYMENT_CODES = ['5', '6', '8'] as const;
export type PaymentCode = (typeof PAYMENT_CODES)[number];
export const FILED_RESULTS = ['PENDING', 'ACCEPTED', 'REJECTED'] as const;
export type FiledResult = (typeof FILED_RESULTS)[number];

/** Whose record it is. НАП never corrects these: it deletes the record and takes another. */
export interface D1Key {
    readonly periodLabel: string;
    readonly employerId: string;
    readonly personId: string;
    /** The form's 5.1: `0` a personal number, `2` a foreigner's or a service number. */
    readonly personIdKind: '0' | '2';
    /** The form's 12. */
    readonly insuredType: '01';
}

/** One declaration 1 record. Amounts are cents, rates hundredths of a percent. The comments name the form's fields. */
export interface D1Record extends D1Key {
    /** 6 and 7. */
    readonly familyName: string;
    readonly initials: string;
    /** 12.1, 12.2, 12.3. */
    readonly occupationGroup: string;
    readonly activityCode: string;
    readonly activityRow: string;
    /** 14 and 15: the day insurance started or ended inside the month. */
    readonly startDay: number | null;
    readonly endDay: number | null;
    /** 16: days in insurance, the legal and the agreed daily hours. */
    readonly insuredDays: number;
    readonly legalDailyHours: number;
    readonly agreedDailyHours: number;
    /** 16.1, 16.2, 16.5, 16.A. */
    readonly paidDays: number;
    readonly fundSickDays: number;
    readonly unpaidLeaveDays: number;
    readonly employerSickDays: number;
    /** 16.7 and 16.8. */
    readonly hours: number;
    readonly overtimeHours: number;
    /** 17 and 18: income for health contributions while the fund pays, and the employer's rate on it. */
    readonly sickHealthIncomeMinor: number;
    readonly sickHealthRateBp: number;
    /** 21. */
    readonly insurableIncomeMinor: number;
    /** 22, without the accident rate: the employer's and the person's part. */
    readonly stateEmployerBp: number;
    readonly stateEmployeeBp: number;
    /** 22.1. */
    readonly healthEmployerBp: number;
    readonly healthEmployeeBp: number;
    /** 22.2. */
    readonly accidentBp: number;
    /** 26. */
    readonly pensionFundEmployerBp: number;
    readonly pensionFundEmployeeBp: number;
    /** 27 and 28: income insured for health alone, and the person's rate on it. */
    readonly healthOnlyIncomeMinor: number;
    readonly healthOnlyRateBp: number;
    /** 29, 31, 31a, 34. */
    readonly grossPayMinor: number;
    readonly taxableIncomeMinor: number;
    readonly incomeTaxMinor: number;
    readonly netPayMinor: number;
}

/** What one declaration 6 column says, in cents. Never negative. */
export interface D6Amounts {
    /** 10, the accident fund included. */
    readonly stateInsuranceMinor: number;
    /** 12, 13, 14, 16. */
    readonly universalPensionMinor: number;
    readonly professionalPensionMinor: number;
    readonly healthInsuranceMinor: number;
    readonly incomeTaxMinor: number;
}
export const ZERO_D6: D6Amounts = { stateInsuranceMinor: 0, universalPensionMinor: 0, professionalPensionMinor: 0, healthInsuranceMinor: 0, incomeTaxMinor: 0 };
export const D6_FIELDS = Object.keys(ZERO_D6) as readonly (keyof D6Amounts)[];

/** The liability each amount of declaration 6 pays. */
export const D6_LIABILITY = {
    stateInsuranceMinor: 'STATE_INSURANCE', universalPensionMinor: 'SUPPLEMENTARY_PENSION', professionalPensionMinor: 'PROFESSIONAL_PENSION',
    healthInsuranceMinor: 'HEALTH_INSURANCE', incomeTaxMinor: 'INCOME_TAX',
} as const satisfies Readonly<Record<keyof D6Amounts, PayrollLiability>>;
/** The amounts a kind of declaration states. */
export const FIELDS_OF_KIND: Readonly<Record<DeclarationKind, readonly (keyof D6Amounts)[]>> = {
    CONTRIBUTIONS: D6_FIELDS.filter((f) => f !== 'incomeTaxMinor'),
    TAX: ['incomeTaxMinor'],
};

/** Whose column it is: a correction names the one it replaces by these. */
export interface D6ColumnKey {
    readonly columnMonth: string;
    readonly paymentCode: PaymentCode;
    readonly columnDay: string;
}
export interface D6Column extends D6ColumnKey {
    readonly columnCode: ColumnCode;
    readonly amounts: D6Amounts;
}

/** One thing found while preparing. Codes, employment ids and liabilities only: no name and no amount. */
export interface DeclarationFinding {
    readonly code: DeclarationFindingCode;
    readonly severity: 'BLOCKER' | 'WARNING';
    readonly employmentId?: string;
    readonly liability?: PayrollLiability;
}

export const DECLARATION_BLOCKERS = [
    // Somebody's record cannot be written yet.
    'IDENTITY_MISSING', 'NAME_NOT_DIVIDED', 'WORKER_NOT_SUPPORTED', 'ACTIVITY_CODE_NOT_FOUR_DIGITS', 'ACTIVITY_ROW_MISSING', 'DAYS_DO_NOT_ADD_UP', 'SAME_PERSON_TWICE',
    // The figures do not agree, by even one cent.
    'PAYROLL_DIFFERS', 'NEGATIVE_AMOUNT',
    // The change cannot be filed as it is.
    'INCREASE_BASIS_NEEDED', 'COLUMN_STATED_TWICE', 'TOO_MANY_COLUMNS', 'PERMISSION_NEEDED',
] as const;
export const DECLARATION_WARNINGS = [
    'PERSON_LEFT_OUT', 'PAY_RUN_WAITING', 'UNPAID_LEAVE_COUNT', 'OVERDUE',
    /** The month withheld tax on food vouchers, which this declaration does not state. */
    'VOUCHER_TAX_APART',
] as const;
export type DeclarationFindingCode = (typeof DECLARATION_BLOCKERS)[number] | (typeof DECLARATION_WARNINGS)[number];

/** Accepted warnings are compared as a list, so both sides use one order. */
export function warningCodesOf(findings: readonly DeclarationFinding[]): string[] {
    return [...new Set(findings.filter((f) => f.severity === 'WARNING').map((f) => f.code))].sort();
}

/** How somebody's name is written on a declaration, when it does not follow from the full name. */
export interface DeclarationNameParts {
    readonly familyName: string;
    readonly initials: string;
}

// ─── Attempts ─────────────────────────────────────────────────────────────

export const ATTEMPT_SERVICES = ['NAP_D1', 'NAP_D6', 'NOI_ANNEX_9', 'NOI_ANNEX_10'] as const;
export type AttemptService = (typeof ATTEMPT_SERVICES)[number];

export const ATTEMPT_STATUSES = ['READY', 'DISPATCHING', 'UNKNOWN', 'RECEIVED', 'ACCEPTED', 'PARTLY_ACCEPTED', 'REJECTED', 'NOT_SENT'] as const;
export type AttemptStatus = (typeof ATTEMPT_STATUSES)[number];
/** Nobody starts another attempt while one of these stands. */
export const OPEN_ATTEMPTS = ['READY', 'DISPATCHING', 'UNKNOWN', 'RECEIVED'] as const;
export const DECIDED_ATTEMPTS = ['ACCEPTED', 'PARTLY_ACCEPTED', 'REJECTED'] as const;

export const ATTEMPT_EVENT_KINDS = [
    'PREPARED', 'HANDED_OFF', 'SIGNING_REFUSED', 'UNCERTAIN', 'RECEIPT', 'RECEIPT_WITHDRAWN', 'ACCEPTED', 'PARTLY_ACCEPTED', 'REJECTED', 'NOT_SENT', 'OWNER_CHANGED',
] as const;
export type AttemptEventKind = (typeof ATTEMPT_EVENT_KINDS)[number];

/** Which steps an attempt may take from where it stands, and where each leaves it. */
export const ATTEMPT_STEPS: Readonly<Record<Exclude<AttemptEventKind, 'PREPARED' | 'OWNER_CHANGED'>, { from: readonly AttemptStatus[]; to: AttemptStatus }>> = {
    HANDED_OFF: { from: ['READY'], to: 'DISPATCHING' },
    SIGNING_REFUSED: { from: ['READY', 'DISPATCHING'], to: 'NOT_SENT' },
    NOT_SENT: { from: ['READY', 'DISPATCHING', 'UNKNOWN'], to: 'NOT_SENT' },
    UNCERTAIN: { from: ['DISPATCHING'], to: 'UNKNOWN' },
    RECEIPT: { from: ['DISPATCHING', 'UNKNOWN'], to: 'RECEIVED' },
    /** The number was another filing's or misread. What happened to the file is then unknown again. */
    RECEIPT_WITHDRAWN: { from: ['RECEIVED'], to: 'UNKNOWN' },
    ACCEPTED: { from: ['RECEIVED'], to: 'ACCEPTED' },
    /** Declaration 1 alone, and only with every record's own result. */
    PARTLY_ACCEPTED: { from: ['RECEIVED'], to: 'PARTLY_ACCEPTED' },
    REJECTED: { from: ['DISPATCHING', 'UNKNOWN', 'RECEIVED'], to: 'REJECTED' },
};

// ─── A filing in doubt ────────────────────────────────────────────────────

export const DISPUTE_OPEN_CODES = ['RESULT_REFUSED', 'RESULT_UNCLEAR', 'FIGURES_DIFFER', 'PAID_TWICE'] as const;
export type DisputeOpenCode = (typeof DISPUTE_OPEN_CODES)[number];
export const DISPUTE_CLOSE_CODES = ['RECONCILED', 'CORRECTION_NEEDED', 'OPENED_IN_ERROR'] as const;
export type DisputeCloseCode = (typeof DISPUTE_CLOSE_CODES)[number];
