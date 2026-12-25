/**
 * The closed lists of a controlled close (Inflect Business P18.2): why a
 * month is reopened, what an outside system still owes, the kinds of closing
 * entry and the titles of the checklist's tasks. Pure and client-safe.
 *
 * @module lib/erp/close/codes
 */
import {
    ERP_CLOSE_SOURCES, ERP_CLOSE_STEPS, ERP_EXTERNAL_CLOSE_SOURCES,
    type ErpCloseSourceCode, type ErpCloseStepCode, type ErpExternalCloseSourceCode,
} from './contract';

export type ErpCloseItemCode = ErpCloseSourceCode | ErpCloseStepCode;

export const ERP_CLOSE_ITEM_STATUSES = ['OPEN', 'SIGNED', 'STALE', 'NOT_APPLICABLE'] as const;
export type ErpCloseItemStatus = (typeof ERP_CLOSE_ITEM_STATUSES)[number];

/** The states of a run that is the month's one live run. */
export const ERP_CLOSE_LIVE_STATUSES = ['OPEN', 'PROVISIONAL', 'LOCKED'] as const;

/** Why a closed month is reopened. */
export const ERP_REOPENING_CODES = ['ERROR_CORRECTION', 'LATE_DOCUMENT', 'AUDIT_ADJUSTMENT', 'TAX_CORRECTION'] as const;
export type ErpReopeningCode = (typeof ERP_REOPENING_CODES)[number];

/** What an outside system still has to deliver for a month. */
export const ERP_CLOSE_PENDING_CODES = ['STOCK_COST', 'PAYROLL_CORRECTION', 'BANK_MOVEMENT', 'OTHER_CORRECTION'] as const;
export type ErpClosePendingCode = (typeof ERP_CLOSE_PENDING_CODES)[number];

export const ERP_CLOSE_ADJUSTMENT_KINDS = ['ACCRUAL', 'PREPAYMENT', 'FX_REMEASUREMENT', 'CLOSING_TRANSFER', 'CORPORATE_TAX', 'OTHER'] as const;
export type ErpCloseAdjustmentKind = (typeof ERP_CLOSE_ADJUSTMENT_KINDS)[number];
/** The kinds whose lines the server computes from the ledger. */
export const ERP_COMPUTED_ADJUSTMENT_KINDS = ['FX_REMEASUREMENT', 'CLOSING_TRANSFER'] as const;
/** The kinds that name the day they are reversed or released on. */
export const ERP_REVERSING_ADJUSTMENT_KINDS = ['ACCRUAL', 'PREPAYMENT'] as const;

/** The task title of each line of the checklist; the period goes in front, never a figure. */
export const ERP_CLOSE_TASK_TITLES: Readonly<Record<ErpCloseItemCode, string>> = {
    UNPOSTED: 'post or clear everything still waiting',
    RECEIVABLES: 'reconcile receivables with the ledger',
    PAYABLES: 'reconcile payables with the ledger',
    VAT: 'reconcile the VAT return with the ledger',
    FIXED_ASSETS: 'reconcile fixed assets with the ledger',
    BANK: 'reconcile bank balances with the ledger',
    PAYROLL: 'reconcile payroll with the ledger',
    INVENTORY: 'reconcile inventory with the ledger',
    TRIAL_BALANCE: 'review the trial balance',
    ACCRUALS: 'confirm accruals, prepayments and other adjustments',
    FX_REMEASUREMENT: 'remeasure foreign currency balances',
    CLOSING_TRANSFER: 'transfer income and expense to the result',
};

export function isExternalCloseSource(code: string): code is ErpExternalCloseSourceCode {
    return (ERP_EXTERNAL_CLOSE_SOURCES as readonly string[]).includes(code);
}

/** The accounting year is the calendar year: December ends it. */
export function isYearEndPeriod(periodCode: string): boolean {
    return periodCode.endsWith('-12');
}

/** The checklist of a month: every source, then the steps it needs. */
export function closeItemsOf(periodCode: string): Array<{ itemCode: ErpCloseItemCode; itemKind: 'SOURCE' | 'STEP' }> {
    return [
        ...ERP_CLOSE_SOURCES.map((itemCode) => ({ itemCode, itemKind: 'SOURCE' as const })),
        ...ERP_CLOSE_STEPS.filter((s) => s !== 'CLOSING_TRANSFER' || isYearEndPeriod(periodCode)).map((itemCode) => ({ itemCode, itemKind: 'STEP' as const })),
    ];
}

const BALANCE = /^-?(?:0|[1-9]\d{0,12})(?:\.\d{1,2})?$/;

/** An outside balance as signed minor units; a balance may exceed what one journal holds. */
export function parseBalanceMinor(text: unknown): bigint | null {
    if (typeof text !== 'string' || !BALANCE.test(text)) return null;
    const negative = text.startsWith('-');
    const [whole, frac = ''] = (negative ? text.slice(1) : text).split('.');
    const minor = BigInt(whole) * BigInt(100) + BigInt((frac + '00').slice(0, 2));
    return negative ? -minor : minor;
}
