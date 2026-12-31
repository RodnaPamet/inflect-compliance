/**
 * What the ERP cash screens share (Inflect Business P21): the paths they
 * read, the filters their addresses carry, how a form becomes a request and
 * what is still missing from it. Every balance on screen is the server's
 * decimal text in its own currency: nothing here adds, converts or guesses
 * one. The total of a count is worked out with the same function the server
 * uses, and the server works it out again.
 *
 * Client-safe: type imports only from the server.
 */
import type { ErpCashBoxView } from '@/app-layer/usecases/erp/cash-boxes';
import type { ErpCashCountView } from '@/app-layer/usecases/erp/cash-counts';
import type { ErpCashForecastView } from '@/app-layer/usecases/erp/cash-forecast';
import type { ErpCashVoucherView, getErpCashVoucher } from '@/app-layer/usecases/erp/cash-vouchers';
import {
    ERP_CASH_COUNT_STATUSES,
    ERP_CASH_PIECES_MAX,
    ERP_CASH_VOUCHER_STATUSES,
    ERP_EURO_DENOMINATIONS,
    countDenominations,
    type DenominationsRefusal,
    type ErpCashCountStatus,
    type ErpCashVarianceCode,
    type ErpCashVoucherKind,
    type ErpCashVoucherStatus,
} from './cash';
import { ERP_FORECAST_DAYS_DEFAULT, ERP_FORECAST_DAYS_MAX } from './cash-forecast';
import { minorAsText, parseAmountMinor } from './ledger';
import { ERP_LEDGER_PAGE_SIZE, newErpCommandId, type Wire } from './ledger-ui';

export type CashForecastWire = Wire<ErpCashForecastView>;
export type CashForecastCurrency = CashForecastWire['currencies'][number];
export type CashForecastDay = CashForecastCurrency['days'][number];
export type CashForecastHolding = CashForecastWire['holdings'][number];
export type CashBoxWire = Wire<ErpCashBoxView>;
export type CashVoucherRow = Wire<ErpCashVoucherView>;
export type CashVoucherWire = Wire<Awaited<ReturnType<typeof getErpCashVoucher>>>;
export type CashCountRow = Wire<ErpCashCountView>;
export interface CashPage<T> {
    items: T[];
    nextCursor: string | null;
}
export interface CashBookOption {
    id: string;
    code: string;
    entityLabel: string;
    /** Today in the book's own time zone; the server takes no later day. */
    today: string;
    /** The server would take a new box, voucher or count in this book from this reader. */
    canPrepare: boolean;
}
/** A ledger account as the pickers read it. */
export interface CashLedgerAccount {
    id: string;
    code: string;
    label: string;
    nature: string;
    currency: string | null;
    restricted: boolean;
    requiredDimensions: string[];
    effectiveFrom: string;
    effectiveTo: string | null;
}

type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'error';
export const CASH_BOX_STATUS_VARIANT: Record<ErpCashBoxView['status'], Tone> = { ACTIVE: 'success', CLOSED: 'neutral' };
export const CASH_VOUCHER_STATUS_VARIANT: Record<ErpCashVoucherStatus, Tone> = { PROPOSED: 'warning', APPROVED: 'success', REJECTED: 'neutral' };
export const CASH_COUNT_STATUS_VARIANT: Record<ErpCashCountStatus, Tone> = { COUNTED: 'warning', ACCEPTED: 'success', RECOUNT: 'info' };

// ─── Paths, relative to the tenant API ────────────────────────────────────

function withQuery(path: string, params: Record<string, string | null | undefined>): string {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
    const text = q.toString();
    return text ? `${path}?${text}` : path;
}

/** A book's forecast. A null day is left out, so the server starts at the book's own today. */
export function cashForecastPath(bookId: string, query: { asOf: string | null; days: number }): string {
    return withQuery(`/erp/books/${bookId}/cash-forecast`, { asOf: query.asOf, days: String(query.days) });
}
export function cashBoxesPath(bookId: string, includeClosed: boolean): string {
    return withQuery(`/erp/books/${bookId}/cash-boxes`, { includeClosed: includeClosed ? 'true' : null });
}
export function cashBoxPath(cashBoxId: string): string {
    return `/erp/cash-boxes/${cashBoxId}`;
}
interface CashListFilter {
    cashBoxId?: string | null;
    status?: string | null;
}
export function cashVouchersPath(bookId: string, filter: CashListFilter, cursor?: string | null): string {
    const status = cashVoucherStatusOf(filter.status);
    return withQuery(`/erp/books/${bookId}/cash-vouchers`, { cashBoxId: filter.cashBoxId, status, limit: String(ERP_LEDGER_PAGE_SIZE), cursor });
}
export function cashVoucherPath(voucherId: string): string {
    return `/erp/cash-vouchers/${voucherId}`;
}
export function cashCountsPath(bookId: string, filter: CashListFilter, cursor?: string | null): string {
    const status = cashCountStatusOf(filter.status);
    return withQuery(`/erp/books/${bookId}/cash-counts`, { cashBoxId: filter.cashBoxId, status, limit: String(ERP_LEDGER_PAGE_SIZE), cursor });
}
export function cashCountPath(countId: string): string {
    return `/erp/cash-counts/${countId}`;
}
/** The posting accounts that carry no control: what a drawer and the other side of a voucher are chosen from. */
export function cashAccountsPath(bookId: string): string {
    return `/erp/books/${bookId}/accounts?kind=POSTING&controlKind=NONE`;
}

/** The status asked for, or null for every one. */
export function cashVoucherStatusOf(value: unknown): ErpCashVoucherStatus | null {
    return (ERP_CASH_VOUCHER_STATUSES as readonly unknown[]).includes(value) ? (value as ErpCashVoucherStatus) : null;
}
export function cashCountStatusOf(value: unknown): ErpCashCountStatus | null {
    return (ERP_CASH_COUNT_STATUSES as readonly unknown[]).includes(value) ? (value as ErpCashCountStatus) : null;
}

/** Keep the record open beside a list in the address, without a navigation. */
export function writeOpenCashRecord(key: 'cashBox' | 'voucher' | 'count', id: string | null): void {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set(key, id);
    else url.searchParams.delete(key);
    window.history.replaceState(window.history.state, '', url.toString());
}

// ─── The forecast ─────────────────────────────────────────────────────────

/** How far ahead the page offers to look. */
export const CASH_FORECAST_HORIZONS = [14, 30, 60, 90, 120] as const;

export interface CashForecastQuery {
    bookId: string;
    /** Null is the book's own today. */
    asOf: string | null;
    days: number;
}

/** The number of days asked for, or the usual one. */
export function cashForecastDaysOf(value: unknown): number {
    const n = typeof value === 'string' && /^\d{1,3}$/.test(value) ? Number(value) : 0;
    return n >= 1 && n <= ERP_FORECAST_DAYS_MAX ? n : ERP_FORECAST_DAYS_DEFAULT;
}

/** The day asked for when it is a real day no later than today, or null. */
export function cashForecastDayOf(value: unknown, today: string): string | null {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value > today) return null;
    const at = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value ? value : null;
}

/** The address of a forecast; what is usual is left out of it. */
export function cashForecastSearch(query: CashForecastQuery): string {
    return withQuery('', { book: query.bookId, asOf: query.asOf, days: query.days === ERP_FORECAST_DAYS_DEFAULT ? null : String(query.days) });
}

/** Euro first, then the others as the server ordered them. Each currency stands alone. */
export function euroFirst<T extends { currency: string }>(rows: readonly T[]): T[] {
    return [...rows.filter((r) => r.currency === 'EUR'), ...rows.filter((r) => r.currency !== 'EUR')];
}

export function isBelowZero(text: string): boolean {
    return text.startsWith('-') && /[1-9]/.test(text);
}
export function isZeroText(text: string): boolean {
    return !/[1-9]/.test(text);
}

/** An account as its number and its name; a dash when the chart no longer names it. */
export function cashAccountName(code: string | null, label: string | null): string {
    return [code, label].filter(Boolean).join(' · ') || '—';
}

/** Whether anything is due to move on a day. */
export function dayMoves(day: Pick<CashForecastDay, 'reservedOut' | 'forecastIn' | 'forecastOut'>): boolean {
    return !isZeroText(day.reservedOut) || !isZeroText(day.forecastIn) || !isZeroText(day.forecastOut);
}

/**
 * The first day, the last one and every day something moves. A day left out
 * has the balance of the day before it, so no day the balance goes below zero
 * is ever left out.
 */
export function daysThatMove(days: readonly CashForecastDay[]): CashForecastDay[] {
    return days.filter((day, index) => index === 0 || index === days.length - 1 || dayMoves(day));
}

/** The days the running balance goes from zero or more to less than zero. */
export function daysGoingBelowZero(days: readonly CashForecastDay[]): string[] {
    return days.filter((day, index) => isBelowZero(day.running) && (index === 0 || !isBelowZero(days[index - 1].running))).map((day) => day.day);
}

// ─── Commands ─────────────────────────────────────────────────────────────

/**
 * The id of one request: the same while the same input is sent again, so an
 * answer lost on the way is read back and nothing is written twice, and a new
 * one as soon as the input changes.
 */
export function cashCommandId(kept: Map<string, string>, prefix: string, input: unknown): string {
    const key = JSON.stringify(input);
    const known = kept.get(key);
    if (known) return known;
    const id = newErpCommandId(prefix);
    kept.set(key, id);
    return id;
}

const inCurrency = (account: CashLedgerAccount, currency: string) => account.currency === null || account.currency === currency;
const ordinary = (account: CashLedgerAccount) => !account.restricted && account.requiredDimensions.length === 0;

/** Whether the server would take this account for a drawer kept in `currency`. */
export function fitsCashBox(account: CashLedgerAccount, currency: string): boolean {
    return account.nature === 'DEBIT' && ordinary(account) && account.effectiveTo === null && inCurrency(account, currency);
}

/** Whether the server would take this account as the other side of a voucher or of a difference: never a drawer's own. */
export function fitsCounterSide(account: CashLedgerAccount, side: { currency: string; day: string; drawerAccountIds: readonly string[] }): boolean {
    return (
        ordinary(account) &&
        inCurrency(account, side.currency) &&
        !side.drawerAccountIds.includes(account.id) &&
        account.effectiveFrom <= side.day &&
        (account.effectiveTo === null || account.effectiveTo >= side.day)
    );
}

// ─── A box ────────────────────────────────────────────────────────────────

export interface CashBoxForm {
    label: string;
    currency: string;
    ledgerAccountId: string;
    custodianUserId: string | null;
}
export type CashBoxMissing = 'label' | 'currency' | 'ledgerAccount' | 'custodian';
export function cashBoxBody(form: CashBoxForm):
    | { ok: true; body: { boxLabel: string; currency: string; ledgerAccountId: string; custodianUserId: string } }
    | { ok: false; missing: CashBoxMissing } {
    const boxLabel = form.label.trim();
    const currency = form.currency.trim().toUpperCase();
    if (!boxLabel) return { ok: false, missing: 'label' };
    if (!/^[A-Z]{3}$/.test(currency)) return { ok: false, missing: 'currency' };
    if (!form.ledgerAccountId) return { ok: false, missing: 'ledgerAccount' };
    if (!form.custodianUserId) return { ok: false, missing: 'custodian' };
    return { ok: true, body: { boxLabel, currency, ledgerAccountId: form.ledgerAccountId, custodianUserId: form.custodianUserId } };
}

// ─── A voucher ────────────────────────────────────────────────────────────

export interface CashVoucherForm {
    cashBoxId: string;
    kind: ErpCashVoucherKind;
    amount: string;
    day: string;
    counterAccountId: string;
    memo: string;
    documentRef: string;
    fiscalReceiptRef: string;
}
export type CashVoucherMissing = 'cashBox' | 'amount' | 'day' | 'counterAccount' | 'memo';
/** A typed amount as the server reads it: spaces and a decimal comma are allowed. */
export function amountInput(text: string): string {
    return text.replace(/[\s\u00a0]/g, '').replace(',', '.');
}
export function cashVoucherBody(form: CashVoucherForm):
    | { ok: true; body: { cashBoxId: string; kind: ErpCashVoucherKind; amount: string; day: string; counterAccountId: string; memo: string; documentRef?: string; fiscalReceiptRef?: string } }
    | { ok: false; missing: CashVoucherMissing } {
    const amount = amountInput(form.amount);
    const memo = form.memo.trim();
    const documentRef = form.documentRef.trim();
    const fiscalReceiptRef = form.fiscalReceiptRef.trim();
    if (!form.cashBoxId) return { ok: false, missing: 'cashBox' };
    if (parseAmountMinor(amount) === null) return { ok: false, missing: 'amount' };
    if (!form.day) return { ok: false, missing: 'day' };
    if (!form.counterAccountId) return { ok: false, missing: 'counterAccount' };
    if (!memo) return { ok: false, missing: 'memo' };
    return {
        ok: true,
        body: {
            cashBoxId: form.cashBoxId, kind: form.kind, amount, day: form.day, counterAccountId: form.counterAccountId, memo,
            ...(documentRef ? { documentRef } : {}), ...(fiscalReceiptRef ? { fiscalReceiptRef } : {}),
        },
    };
}

// ─── A count ──────────────────────────────────────────────────────────────

export interface CashCountLine {
    value: string;
    /** As typed; empty is none of this kind. */
    pieces: string;
}
/** The euro notes and coins, or for another currency one line to name a note or coin on. */
export function blankCountLines(currency: string): CashCountLine[] {
    return currency === 'EUR' ? ERP_EURO_DENOMINATIONS.map((v) => ({ value: minorAsText(v), pieces: '' })) : [{ value: '', pieces: '' }];
}

export type CashCountResult =
    | { ok: true; denominations: Array<{ value: string; pieces: number }>; total: string }
    | { ok: false; problem: DenominationsRefusal };

/**
 * What the lines add up to. A line with no pieces is none of that kind; a
 * drawer said to be empty is sent as zero pieces, never as no lines at all.
 */
export function countLines(lines: readonly CashCountLine[], currency: string, empty: boolean): CashCountResult {
    const rows: Array<{ value: string; pieces: number }> = [];
    if (empty) {
        rows.push({ value: '1.00', pieces: 0 });
    } else {
        for (const line of lines) {
            const pieces = line.pieces.replace(/[\s\u00a0]/g, '');
            const value = amountInput(line.value);
            // A euro line left blank is none of that kind; a value typed by hand asks for its pieces.
            if (pieces === '' && (currency === 'EUR' || value === '')) continue;
            if (!/^\d+$/.test(pieces) || Number(pieces) > ERP_CASH_PIECES_MAX) return { ok: false, problem: 'PIECES' };
            if (Number(pieces) > 0) rows.push({ value, pieces: Number(pieces) });
        }
    }
    const counted = countDenominations(rows, currency);
    if ('refusal' in counted) return { ok: false, problem: counted.refusal };
    return { ok: true, denominations: rows, total: minorAsText(counted.totalMinor) };
}

export type CashReviewStep = 'accept' | 'recount';
export type CashReviewMissing = 'code' | 'account';
/** A reason and an account go only with a difference that is accepted. */
export function cashReviewBody(
    step: CashReviewStep,
    count: { version: number; hasVariance: boolean },
    form: { code: ErpCashVarianceCode | ''; accountId: string },
): { ok: true; body: Record<string, unknown> } | { ok: false; missing: CashReviewMissing } {
    if (step === 'recount') return { ok: true, body: { expectedVersion: count.version, decision: 'RECOUNT' } };
    if (!count.hasVariance) return { ok: true, body: { expectedVersion: count.version, decision: 'ACCEPT' } };
    if (!form.code) return { ok: false, missing: 'code' };
    if (!form.accountId) return { ok: false, missing: 'account' };
    return { ok: true, body: { expectedVersion: count.version, decision: 'ACCEPT', varianceCode: form.code, varianceAccountId: form.accountId } };
}
