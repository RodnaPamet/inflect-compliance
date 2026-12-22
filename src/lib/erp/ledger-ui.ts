/**
 * What the ERP ledger screens share (Inflect Business P15.3b): the paths
 * they read, how they show an amount, and how they build a journal before it
 * is sent. Every figure on screen is the server's: an amount is the decimal
 * text a report or a journal returned, shown in its own currency, never
 * added up here. The draft check below only spares a round trip; the server
 * checks the journal again and its refusal is what counts.
 *
 * Client-safe: no server import.
 */
import { minorAsText, parseAmountMinor } from './ledger';

/** A server value as it crosses to the browser: every date is its ISO text. */
export type Wire<T> = T extends Date
    ? string
    : T extends readonly (infer U)[]
      ? Wire<U>[]
      : T extends object
        ? { [K in keyof T]: Wire<T[K]> }
        : T;

export function toWire<T>(value: T): Wire<T> {
    return JSON.parse(JSON.stringify(value)) as Wire<T>;
}

export const ERP_JOURNAL_STATUSES = ['DRAFT', 'POSTED', 'DISCARDED'] as const;
export type ErpJournalStatusValue = (typeof ERP_JOURNAL_STATUSES)[number];
export const ERP_JOURNAL_KINDS = ['MANUAL', 'OPENING', 'SOURCE', 'REVERSAL'] as const;
export type ErpJournalKindValue = (typeof ERP_JOURNAL_KINDS)[number];

/** The badge tone of a journal's status. */
export const ERP_JOURNAL_STATUS_VARIANT: Record<ErpJournalStatusValue, 'neutral' | 'success' | 'warning'> = {
    DRAFT: 'warning',
    POSTED: 'success',
    DISCARDED: 'neutral',
};

/** Journals read per page: the API's cap. */
export const ERP_LEDGER_PAGE_SIZE = 100;

const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Whether a value is a period code (`YYYY-MM`). */
export function isPeriodText(value: unknown): value is string {
    return typeof value === 'string' && PERIOD.test(value);
}

/** A record id as the API accepts it. */
export function isLedgerRecordId(value: unknown): value is string {
    return typeof value === 'string' && value.length >= 1 && value.length <= 64;
}

export interface LedgerWindow {
    from?: string | null;
    to?: string | null;
}

function query(params: Record<string, string | null | undefined>): string {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
    const s = q.toString();
    return s ? `?${s}` : '';
}

/** The trial balance of a book over a window (relative to the tenant API). */
export function trialBalancePath(bookId: string, window: LedgerWindow): string {
    return `/erp/books/${bookId}/trial-balance${query({ from: window.from, to: window.to })}`;
}

/** One account's ledger over a window, a page at a time. */
export function accountLedgerPath(accountId: string, window: LedgerWindow, cursor?: string | null): string {
    return `/erp/accounts/${accountId}/ledger${query({ from: window.from, to: window.to, limit: String(ERP_LEDGER_PAGE_SIZE), cursor })}`;
}

export interface JournalListFilter {
    status?: string | null;
    kind?: string | null;
    periodCode?: string | null;
}

/** A book's journals, newest first, a page at a time. Unknown values are left out. */
export function journalListPath(bookId: string, filter: JournalListFilter, cursor?: string | null): string {
    return `/erp/books/${bookId}/journals${query({
        status: (ERP_JOURNAL_STATUSES as readonly string[]).includes(filter.status ?? '') ? filter.status : null,
        kind: (ERP_JOURNAL_KINDS as readonly string[]).includes(filter.kind ?? '') ? filter.kind : null,
        periodCode: isPeriodText(filter.periodCode) ? filter.periodCode : null,
        limit: String(ERP_LEDGER_PAGE_SIZE),
        cursor,
    })}`;
}

/** A fresh command id: one per dialog opening, kept across its retries. */
export function newErpCommandId(prefix: string): string {
    const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    return `${prefix}-${random}`;
}

/**
 * An amount the server returned, in its currency and the reader's locale; a
 * zero reads as a dash so a turnover sheet shows what moved.
 */
export function ledgerAmountText(text: string | null | undefined, currency: string, locale: string): string {
    if (!text || /^-?0+(\.0+)?$/.test(text)) return '—';
    const n = Number(text);
    if (!Number.isFinite(n)) return text;
    try {
        return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(n);
    } catch {
        return `${text} ${currency}`;
    }
}

// ─── Journal entry ────────────────────────────────────────────────────────

export interface JournalFormLine {
    accountCode: string;
    side: 'DEBIT' | 'CREDIT';
    amount: string;
    memo: string;
}

export interface JournalForm {
    entryDate: string;
    memo: string;
    lines: readonly JournalFormLine[];
}

export type JournalFormMissing = 'entryDate' | 'lines' | 'account' | 'amount' | 'balance';

/** The debit and credit totals of a form's lines, as decimal text; null when an amount does not read. */
export function journalFormTotals(lines: readonly JournalFormLine[]): { debit: string; credit: string; balanced: boolean } | null {
    let debit = 0;
    let credit = 0;
    for (const l of lines) {
        if (l.amount.trim() === '') continue;
        const minor = parseAmountMinor(l.amount.trim());
        if (minor === null) return null;
        if (l.side === 'DEBIT') debit += minor;
        else credit += minor;
    }
    return { debit: minorAsText(debit), credit: minorAsText(credit), balanced: debit === credit && debit > 0 };
}

/**
 * The draft body the journals route takes, or the first thing missing. The
 * lines keep their order; an empty memo is left out.
 */
export function journalDraftBody(form: JournalForm, commandId: string):
    | { ok: true; body: { commandId: string; entryDate: string; memo?: string; lines: Array<{ accountCode: string; side: 'DEBIT' | 'CREDIT'; amount: string; memo?: string }> } }
    | { ok: false; missing: JournalFormMissing } {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.entryDate)) return { ok: false, missing: 'entryDate' };
    if (form.lines.length < 2) return { ok: false, missing: 'lines' };
    for (const l of form.lines) {
        if (l.accountCode.trim() === '') return { ok: false, missing: 'account' };
        if (parseAmountMinor(l.amount.trim()) === null) return { ok: false, missing: 'amount' };
    }
    const totals = journalFormTotals(form.lines);
    if (!totals || !totals.balanced) return { ok: false, missing: 'balance' };
    const memo = form.memo.trim();
    return {
        ok: true,
        body: {
            commandId,
            entryDate: form.entryDate,
            ...(memo ? { memo } : {}),
            lines: form.lines.map((l) => ({
                accountCode: l.accountCode.trim(),
                side: l.side,
                amount: l.amount.trim(),
                ...(l.memo.trim() ? { memo: l.memo.trim() } : {}),
            })),
        },
    };
}
