/**
 * Pure rules for an ERP book's general ledger (Inflect Business P15). No
 * database, no clock: every caller passes its dates and amounts.
 *
 * The chart of accounts (P15.1): an account is a POSTING account, which takes
 * lines, or a PARENT account, which only groups others. Its nature says which
 * side increases it. A control account belongs to one subledger: only that
 * subledger's source events (and an opening) post to it, never a manual
 * journal. The database holds the same shapes in CHECKs.
 *
 * @module lib/erp/ledger
 */

/** Digits as the chart numbers them, with up to two analytical parts. */
export const ACCOUNT_CODE = /^[0-9]{2,8}(\.[0-9A-Z]{1,8}){0,2}$/;

/** A financial statement line: a prefix and a dotted path. */
export const STATEMENT_LINE = /^(BS|PL|OB)(\.[A-Z0-9]{1,6}){1,6}$/;

/** A dimension value's code. */
export const DIMENSION_CODE = /^[A-Z0-9][A-Z0-9_-]{0,19}$/;

/** An ISO currency code. */
export const CURRENCY_CODE = /^[A-Z]{3}$/;

export const ERP_ACCOUNT_NATURES = ['DEBIT', 'CREDIT'] as const;
export type ErpAccountNatureValue = (typeof ERP_ACCOUNT_NATURES)[number];

export const ERP_ACCOUNT_KINDS = ['POSTING', 'PARENT'] as const;
export type ErpAccountKindValue = (typeof ERP_ACCOUNT_KINDS)[number];

/** The subledgers a control account may belong to; `NONE` is an ordinary account. */
export const ERP_CONTROL_KINDS = ['NONE', 'RECEIVABLE', 'PAYABLE', 'VAT', 'PAYROLL', 'INVENTORY', 'BANK'] as const;
export type ErpControlKindValue = (typeof ERP_CONTROL_KINDS)[number];

export const ERP_DIMENSIONS = ['COST_CENTER', 'PROJECT', 'DEPARTMENT'] as const;
export type ErpDimensionValueKind = (typeof ERP_DIMENSIONS)[number];

/** Normalise an account code: trimmed, capitals in its analytical parts. */
export function normaliseAccountCode(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const code = raw.trim().toUpperCase();
    return ACCOUNT_CODE.test(code) ? code : null;
}

/** Whether an account is open for a line on a day (`YYYY-MM-DD`, inclusive). */
export function accountOpenOn(account: { effectiveFrom: string; effectiveTo: string | null }, day: string): boolean {
    return day >= account.effectiveFrom && (account.effectiveTo === null || day <= account.effectiveTo);
}

/** The required dimensions, unique and in the enum's order. */
export function sortDimensions(dims: readonly string[]): ErpDimensionValueKind[] {
    const set = new Set(dims);
    return ERP_DIMENSIONS.filter((d) => set.has(d));
}
