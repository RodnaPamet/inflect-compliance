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

// ─── Amounts (P15.2) ──────────────────────────────────────────────────────

/** The largest amount one line or one journal carries, in minor units. */
export const ERP_MAX_MINOR = 2_000_000_000;

/** The most lines one journal carries. */
export const ERP_MAX_JOURNAL_LINES = 200;

/** The most lines an opening (and the reversal of one) carries: one per open item, so far more than a day's entry. */
export const ERP_MAX_OPENING_LINES = 5_000;

const AMOUNT = /^(0|[1-9][0-9]{0,9})(\.[0-9]{1,2})?$/;
const RATE = /^(0|[1-9][0-9]{0,5})(\.[0-9]{1,9})?$/;

/**
 * A positive amount written as decimal text with at most two decimals, as
 * minor units. Anything else (a third decimal, a sign, an exponent, zero,
 * more than `ERP_MAX_MINOR`) is null: the ledger never rounds what it is
 * given.
 */
export function parseAmountMinor(text: unknown): number | null {
    if (typeof text !== 'string' || !AMOUNT.test(text)) return null;
    const [whole, frac = ''] = text.split('.');
    const minor = BigInt(whole) * BigInt(100) + BigInt((frac + '00').slice(0, 2));
    if (minor <= BigInt(0) || minor > BigInt(ERP_MAX_MINOR)) return null;
    return Number(minor);
}

/** Minor units as decimal text with two decimals (`-12.30`). */
export function minorAsText(minor: number | bigint): string {
    const v = BigInt(minor);
    const neg = v < BigInt(0);
    const a = neg ? -v : v;
    const s = `${a / BigInt(100)}.${(a % BigInt(100)).toString().padStart(2, '0')}`;
    return neg ? `-${s}` : s;
}

/** Whether a rate is positive decimal text with at most nine decimals. */
export function isRateText(text: unknown): text is string {
    return typeof text === 'string' && RATE.test(text) && /[1-9]/.test(text);
}

/**
 * An amount in minor units times a rate, rounded half away from zero to minor
 * units. Exact: BigInt arithmetic over the rate's decimal digits.
 */
export function convertMinor(amountMinor: number, rate: string): number {
    const [whole, frac = ''] = rate.split('.');
    const scale = BigInt(10) ** BigInt(frac.length);
    const r = BigInt(whole) * scale + BigInt(frac || '0');
    const product = BigInt(amountMinor) * r;
    const q = product / scale;
    const rem = product % scale;
    return Number(rem * BigInt(2) >= scale ? q + BigInt(1) : q);
}

export interface PlannedLineAmount {
    readonly debitMinor: number;
    readonly creditMinor: number;
}

/** The debit and credit totals of a journal's lines, and whether they agree. */
export function journalTotals(lines: readonly PlannedLineAmount[]): { debitMinor: number; creditMinor: number; balanced: boolean } {
    let debit = BigInt(0);
    let credit = BigInt(0);
    for (const l of lines) {
        debit += BigInt(l.debitMinor);
        credit += BigInt(l.creditMinor);
    }
    return { debitMinor: Number(debit), creditMinor: Number(credit), balanced: debit === credit && debit > BigInt(0) };
}

/** A source system, document type or effect type: capitals, digits and `_`. */
export const SOURCE_CODE = /^[A-Z][A-Z0-9_]{1,31}$/;

/** Source systems only the ledger itself writes. */
export const RESERVED_SOURCE_SYSTEMS = ['MANUAL', 'OPENING', 'REVERSAL'] as const;

/** A signed amount as decimal text (`-12.30`), as minor units, or null. */
export function parseSignedMinor(text: unknown): number | null {
    if (typeof text !== 'string') return null;
    if (text === '0' || text === '0.00') return 0;
    const negative = text.startsWith('-');
    const minor = parseAmountMinor(negative ? text.slice(1) : text);
    if (minor === null) return null;
    return negative ? -minor : minor;
}

export interface OpeningControlLine {
    readonly accountCode: string;
    readonly controlKind: string;
    readonly debitMinor: number;
    readonly creditMinor: number;
}

export interface OpeningMismatch {
    readonly accountCode: string;
    /** What the import declared the control account's balance to be, or null. */
    readonly declared: string | null;
    /** What the opening's open items on it sum to. */
    readonly lines: string;
}

/**
 * Where an opening's open receivables and payables do not sum, per control
 * account, to the balance the import declared for it. Empty means matched.
 * `declaredMinor` is signed: a debit balance is positive.
 */
export function openingMismatches(lines: readonly OpeningControlLine[], declaredMinor: Readonly<Record<string, number>>): OpeningMismatch[] {
    const actual = new Map<string, bigint>();
    for (const l of lines) {
        if (l.controlKind !== 'RECEIVABLE' && l.controlKind !== 'PAYABLE') continue;
        actual.set(l.accountCode, (actual.get(l.accountCode) ?? BigInt(0)) + BigInt(l.debitMinor) - BigInt(l.creditMinor));
    }
    const out: OpeningMismatch[] = [];
    for (const code of [...new Set([...actual.keys(), ...Object.keys(declaredMinor)])].sort()) {
        const got = actual.get(code) ?? BigInt(0);
        const declared = declaredMinor[code];
        if (declared === undefined || BigInt(declared) !== got) {
            out.push({ accountCode: code, declared: declared === undefined ? null : minorAsText(declared), lines: minorAsText(got) });
        }
    }
    return out;
}
