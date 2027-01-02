/**
 * What the parts of a controlled close agree on (Inflect Business P18): the
 * sources a month is reconciled against, what a source answers, and the names
 * the closing journals are posted under. Pure and client-safe.
 *
 * A source answers from what is stored NOW: its figures beside the ledger's,
 * what still holds it back, and a WATERMARK, the hash of everything it read.
 * A signature on the checklist names the watermark, and the final lock reads
 * every source again: one whose watermark moved is stale and nothing locks.
 *
 * @module lib/erp/close/contract
 */

/** The sources of a month's close, in the order they are worked through. */
export const ERP_CLOSE_SOURCES = [
    'UNPOSTED',
    'RECEIVABLES',
    'PAYABLES',
    'VAT',
    'FIXED_ASSETS',
    'BANK',
    'PAYROLL',
    'INVENTORY',
    'TRIAL_BALANCE',
] as const;
export type ErpCloseSourceCode = (typeof ERP_CLOSE_SOURCES)[number];

/**
 * The sources a reviewed import states. Payroll is stated only for a month
 * with no pay run in ERP: a month that has one is read from its runs.
 */
export const ERP_EXTERNAL_CLOSE_SOURCES = ['BANK', 'PAYROLL', 'INVENTORY'] as const;
export type ErpExternalCloseSourceCode = (typeof ERP_EXTERNAL_CLOSE_SOURCES)[number];

/** The steps of a close that are not a reconciliation. */
export const ERP_CLOSE_STEPS = ['ACCRUALS', 'FX_REMEASUREMENT', 'CLOSING_TRANSFER'] as const;
export type ErpCloseStepCode = (typeof ERP_CLOSE_STEPS)[number];

/**
 * One compared figure. Amounts are signed minor units as text, debit positive.
 * All three are null when they would say what somebody earns; `matches` then
 * says whether they were equal, and it stands on no other figure.
 */
export interface CloseFigure {
    /** A code naming the figure, for the screen's catalogue. */
    readonly figure: string;
    readonly accountCode?: string;
    readonly currency: string;
    readonly ledgerMinor: string | null;
    readonly sourceMinor: string | null;
    readonly differenceMinor: string | null;
    readonly withheld?: 'TOO_FEW_PEOPLE';
    readonly matches?: boolean;
}

/** Whether both sides of a figure are equal, told also of one whose amounts are withheld. */
export function figureMatches(f: Pick<CloseFigure, 'differenceMinor' | 'matches'>): boolean {
    return f.differenceMinor === null ? f.matches === true : f.differenceMinor === '0';
}

/** Why a source cannot be signed. */
export interface CloseBlocker {
    readonly code: string;
    /** The record it is about, by its number or reference; never a person. */
    readonly ref?: string;
    readonly count?: number;
    /** What all the records of the code come to, in minor units of the month's currency. Left out where it is not known. */
    readonly amountMinor?: string;
}

/** Something that explains a source beside its figures and holds nothing back. */
export interface CloseExplained {
    readonly code: string;
    readonly ref?: string;
    readonly count: number;
    /** Canonical decimal text, in the item's own unit. */
    readonly quantity?: string;
    /** Signed minor units as text. */
    readonly amountMinor?: string;
}

export interface CloseSourceReading {
    readonly code: ErpCloseSourceCode;
    /** Whether the month holds anything of this source. */
    readonly applies: boolean;
    /** Applies, every difference is zero and nothing blocks. */
    readonly agrees: boolean;
    /** SHA-256 of everything read, blockers included. */
    readonly watermark: string;
    readonly figures: readonly CloseFigure[];
    readonly blockers: readonly CloseBlocker[];
    /**
     * What somebody should know that does not hold the month. Left out of the
     * watermark and of what a freeze keeps, so it moves no signature. A signed
     * line keeps the whole reading it was signed on, warnings included.
     */
    readonly warnings?: readonly CloseBlocker[];
    /** Set on a payroll line read from ERP's own pay runs, whose balance nobody states. */
    readonly readFrom?: 'PAY_RUNS';
    /** The first of what explains it; each carries how many there are. */
    readonly explained?: readonly CloseExplained[];
}

/** The source system fixed-asset journals are posted under. */
export const ERP_ASSETS_SOURCE_SYSTEM = 'ERP_ASSETS';
/** The source system closing journals are posted under; the document type is the adjustment's kind. */
export const ERP_CLOSE_SOURCE_SYSTEM = 'ERP_CLOSE';
/** The document type of the year-end transfer of income and expense to the result. */
export const ERP_CLOSING_TRANSFER_DOCUMENT = 'CLOSING_TRANSFER';

/** The version of the packet a provisional close gives the tax computation (P19). */
export const ERP_PROVISIONAL_CLOSE_CONTRACT = 'inflect-erp-provisional-close/1';
