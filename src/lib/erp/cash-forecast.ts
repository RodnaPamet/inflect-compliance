/**
 * The dated cash forecast of a book, as pure arithmetic (Inflect Business
 * P21). Three things are kept apart and never mixed: what the books hold
 * (actual), what is on its way out in a live payment (reserved), and what is
 * expected by the day it falls due. Every figure is per currency; nothing is
 * converted.
 *
 * An amount is counted once: what an item already has in live payments is
 * reserved and leaves the expectation, and a settled payment is neither,
 * because the books already show it. A disputed amount is left out and shown
 * apart. A credit note reduces what the same counterparty is expected to pay
 * or be paid, the earliest due first. What was due before the first day is
 * expected on it.
 *
 * No database, no clock, no Node built-in, so a screen may read it.
 *
 * @module lib/erp/cash-forecast
 */
import { daysBetween, disputedPart } from './open-items';

/** The days a forecast covers when nobody says, and at most. */
export const ERP_FORECAST_DAYS_DEFAULT = 30;
export const ERP_FORECAST_DAYS_MAX = 120;
/** The most open items of one side a forecast reads. */
export const ERP_FORECAST_ITEMS_MAX = 2000;
/** The most approved taxes and salaries a forecast reads. */
export const ERP_FORECAST_OBLIGATIONS_MAX = 1000;

export const ERP_FORECAST_GAPS = ['RECEIVABLES_TRUNCATED', 'PAYABLES_TRUNCATED', 'OBLIGATIONS_TRUNCATED', 'HOLDINGS_TRUNCATED'] as const;
export type ErpForecastGap = (typeof ERP_FORECAST_GAPS)[number];

/** The calendar day (`YYYY-MM-DD`) an instant falls on in an IANA zone. */
export function dayInZone(instant: Date, timeZone: string): string {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(instant);
    const of = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return `${of('year').padStart(4, '0')}-${of('month')}-${of('day')}`;
}

/** The day `n` calendar days after `day`. Days are dates, so no clock change moves one. */
export function dayAfter(day: string, n: number): string {
    return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** An open receivable or payable, as owed from the book's side. */
export interface ForecastItem {
    readonly id: string;
    readonly counterpartyId: string;
    readonly currency: string;
    /** The due day, or the entry day when the document names none. */
    readonly day: string;
    /** Negative for a credit note or money not yet applied. */
    readonly owedMinor: number;
    readonly disputedMinor: number;
    /** What live payments already carry of it. */
    readonly inPaymentsMinor: number;
}

/** An amount expected on a day, or reserved for one. */
export interface DatedAmount {
    readonly currency: string;
    readonly day: string;
    readonly amountMinor: number;
}

export interface CashForecastInput {
    readonly asOfDay: string;
    readonly days: number;
    /** What each bank account and cash box holds in the books. */
    readonly holdings: readonly { readonly currency: string; readonly actualMinor: number }[];
    /** Money in live payments, on the day each leaves. */
    readonly reservations: readonly DatedAmount[];
    readonly receivables: readonly ForecastItem[];
    readonly payables: readonly ForecastItem[];
    /** Approved taxes and salaries, less what is already paid or in payments. */
    readonly obligations: readonly DatedAmount[];
}

export interface ForecastDay {
    readonly day: string;
    readonly reservedOutMinor: number;
    readonly forecastInMinor: number;
    readonly forecastOutMinor: number;
    /** What would be held at the end of the day. */
    readonly runningMinor: number;
}

export interface InOut {
    inMinor: number;
    outMinor: number;
}

export interface CurrencyForecast {
    readonly currency: string;
    readonly actualMinor: number;
    readonly reservedMinor: number;
    readonly availableMinor: number;
    readonly days: readonly ForecastDay[];
    /** The part of the first day that was due before it. */
    readonly overdue: InOut;
    /** Disputed, in no day. */
    readonly disputed: InOut;
    /** Credit no open amount of its counterparty takes up, in no day. */
    readonly unusedCredit: InOut;
    /** Due after the last day. */
    readonly beyond: InOut & { reservedOutMinor: number };
    readonly lowest: { readonly day: string; readonly runningMinor: number };
}

/**
 * What is still expected of each item after disputes, live payments and the
 * counterparty's credits. Credits are taken up by the earliest due first, in
 * the same currency only.
 */
export function expectedOf(items: readonly ForecastItem[]): { expected: DatedAmount[]; disputed: Map<string, number>; unusedCredit: Map<string, number> } {
    const disputed = new Map<string, number>();
    const unusedCredit = new Map<string, number>();
    const expected: DatedAmount[] = [];
    const parties = new Map<string, ForecastItem[]>();
    for (const i of items) {
        const key = JSON.stringify([i.counterpartyId, i.currency]);
        parties.set(key, [...(parties.get(key) ?? []), i]);
    }
    for (const own of parties.values()) {
        const currency = own[0].currency;
        let credit = own.reduce((n, i) => n + Math.max(0, -i.owedMinor), 0);
        const owed = own.filter((i) => i.owedMinor > 0).sort((a, b) => (a.day === b.day ? (a.id < b.id ? -1 : 1) : a.day < b.day ? -1 : 1));
        for (const i of owed) {
            const held = disputedPart(i.owedMinor, i.disputedMinor);
            if (held > 0) add(disputed, currency, held);
            const left = Math.max(0, i.owedMinor - held - Math.max(0, i.inPaymentsMinor));
            const taken = Math.min(credit, left);
            credit -= taken;
            if (left > taken) expected.push({ currency, day: i.day, amountMinor: left - taken });
        }
        if (credit > 0) add(unusedCredit, currency, credit);
    }
    return { expected, disputed, unusedCredit };
}

function add(sums: Map<string, number>, currency: string, minor: number): void {
    sums.set(currency, (sums.get(currency) ?? 0) + minor);
}

export function planCashForecast(input: CashForecastInput): CurrencyForecast[] {
    const incoming = expectedOf(input.receivables);
    const outgoing = expectedOf(input.payables);
    const out = [...outgoing.expected, ...input.obligations.filter((o) => o.amountMinor > 0)];
    const currencies = [...new Set([
        ...input.holdings, ...input.reservations, ...input.receivables, ...input.payables, ...input.obligations,
    ].map((r) => r.currency))].sort();

    return currencies.map((currency) => {
        const buckets = Array.from({ length: input.days }, (_, i) => ({ day: dayAfter(input.asOfDay, i), reserved: 0, in: 0, out: 0 }));
        const overdue: InOut = { inMinor: 0, outMinor: 0 };
        const beyond = { inMinor: 0, outMinor: 0, reservedOutMinor: 0 };
        const place = (rows: readonly DatedAmount[], onto: 'reserved' | 'in' | 'out') => {
            for (const r of rows) {
                if (r.currency !== currency) continue;
                const at = daysBetween(input.asOfDay, r.day);
                if (at >= input.days) {
                    if (onto === 'reserved') beyond.reservedOutMinor += r.amountMinor;
                    else if (onto === 'in') beyond.inMinor += r.amountMinor;
                    else beyond.outMinor += r.amountMinor;
                    continue;
                }
                buckets[Math.max(0, at)][onto] += r.amountMinor;
                if (at < 0 && onto === 'in') overdue.inMinor += r.amountMinor;
                if (at < 0 && onto === 'out') overdue.outMinor += r.amountMinor;
            }
        };
        place(input.reservations, 'reserved');
        place(incoming.expected, 'in');
        place(out, 'out');

        const actualMinor = input.holdings.reduce((n, h) => (h.currency === currency ? n + h.actualMinor : n), 0);
        const reservedMinor = input.reservations.reduce((n, r) => (r.currency === currency ? n + r.amountMinor : n), 0);
        let runningMinor = actualMinor;
        const days = buckets.map((b) => {
            runningMinor += b.in - b.reserved - b.out;
            return { day: b.day, reservedOutMinor: b.reserved, forecastInMinor: b.in, forecastOutMinor: b.out, runningMinor };
        });
        const lowest = days.reduce((low, d) => (d.runningMinor < low.runningMinor ? d : low), days[0]);
        return {
            currency, actualMinor, reservedMinor, availableMinor: actualMinor - reservedMinor, days, overdue,
            disputed: { inMinor: incoming.disputed.get(currency) ?? 0, outMinor: outgoing.disputed.get(currency) ?? 0 },
            unusedCredit: { inMinor: incoming.unusedCredit.get(currency) ?? 0, outMinor: outgoing.unusedCredit.get(currency) ?? 0 },
            beyond, lowest: { day: lowest.day, runningMinor: lowest.runningMinor },
        };
    });
}

/**
 * Salaries as one figure per currency, for a reader who may not see them
 * apart: a day holding one salary would show it. The whole is placed on the
 * earliest day, so the forecast is never more hopeful than the days are.
 */
export function salariesAsOne(rows: readonly DatedAmount[]): DatedAmount[] {
    const byCurrency = new Map<string, { day: string; amountMinor: number }>();
    for (const r of rows) {
        if (r.amountMinor <= 0) continue;
        const one = byCurrency.get(r.currency);
        byCurrency.set(r.currency, { day: one && one.day < r.day ? one.day : r.day, amountMinor: (one?.amountMinor ?? 0) + r.amountMinor });
    }
    return [...byCurrency.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([currency, r]) => ({ currency, ...r }));
}
