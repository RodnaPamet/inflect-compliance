/**
 * Late interest between businesses (Inflect Business P31), pure.
 *
 * Търговски закон, чл. 309а: a business that is paid late may claim interest
 * at the European Central Bank's main refinancing rate in force on 1 January
 * (for the first half of the year) or 1 July (for the second) plus eight
 * percentage points, and at least EUR 40 for the cost of collecting, without
 * a notice. It is a claim, not a penalty, and nothing here posts it, puts it
 * on an invoice or decides to claim it.
 *
 * How the days are read: every day after the due day counts, up to and
 * including the day asked about, or the day a payment arrived. A day's
 * interest is 1/360 of the yearly rate of the half-year the day falls in, on
 * what was still owed when the day began. A half-year's days are added up
 * exactly and rounded once, to the cent, half up. No accountant has reviewed
 * this reading.
 *
 * What it refuses to guess: a half-year whose rate is not known is named and
 * left without a figure (the last known rate is never carried on), a claim in
 * another currency gets none, and days before 2026, when Bulgaria's currency
 * was the lev and the rate the BNB's, are counted and left out.
 *
 * Interest on late TAX is another rule and has no calculator here.
 *
 * @module lib/erp/late-interest
 */
import { daysBetween } from './open-items';

export interface LateInterestRate {
    /** The half-year the rate is for: `YYYY-01-01` or `YYYY-07-01`. */
    fromDay: string;
    /** The bank's main refinancing rate in force on that day, in percent. */
    mainRate: string;
    /** The page it was read on. */
    source: string;
    /** The day somebody read it there. */
    readOn: string;
}

const ECB_KEY_RATES_PAGE = 'https://www.ecb.europa.eu/stats/policy_and_exchange_rates/key_ecb_interest_rates/html/index.en.html';

/** The rates Inflect carries. A later half-year is recorded by the workspace (`ErpLateInterestRate`). */
export const LATE_INTEREST_RATES: readonly LateInterestRate[] = [
    { fromDay: '2026-01-01', mainRate: '2.15', source: ECB_KEY_RATES_PAGE, readOn: '2027-01-01' },
    { fromDay: '2026-07-01', mainRate: '2.40', source: ECB_KEY_RATES_PAGE, readOn: '2027-01-01' },
    { fromDay: '2027-01-01', mainRate: '2.90', source: ECB_KEY_RATES_PAGE, readOn: '2027-01-01' },
];

/** What the law adds to the bank's rate, in percentage points. */
export const LATE_INTEREST_POINTS = 8;
/** The least a creditor may claim for the cost of collecting one late payment. */
export const COLLECTION_COST_EUR_MINOR = 4000;
/** The first day this rule is calculated for. */
export const LATE_INTEREST_FIRST_DAY = '2026-01-01';
/** Days a year has in this calculation. */
export const LATE_INTEREST_YEAR_DAYS = 360;

const DAY_MS = 86_400_000;
const addDay = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const later = (a: string, b: string) => (a > b ? a : b);
const earlier = (a: string, b: string) => (a < b ? a : b);

/** The first day of the half-year a day falls in. */
export function halfYearOf(day: string): string {
    return `${day.slice(0, 4)}-${day.slice(5, 7) < '07' ? '01' : '07'}-01`;
}

function nextHalfYear(halfYear: string): string {
    return halfYear.slice(5, 7) === '01' ? `${halfYear.slice(0, 4)}-07-01` : `${Number(halfYear.slice(0, 4)) + 1}-01-01`;
}

/** The half-years begun by a day that have no rate yet, oldest first. */
export function halfYearsWithoutRate(rates: readonly Pick<LateInterestRate, 'fromDay'>[], asOfDay: string): string[] {
    const missing: string[] = [];
    for (let half = LATE_INTEREST_FIRST_DAY; half <= asOfDay; half = nextHalfYear(half)) {
        if (!rates.some((r) => r.fromDay === half)) missing.push(half);
    }
    return missing;
}

/** A rate in hundredths of a percent: `2.15` is 215. Null for anything that is not a rate below 100. */
export function rateHundredths(text: unknown): number | null {
    if (typeof text !== 'string') return null;
    const m = /^(0|[1-9][0-9]?)(?:[.]([0-9]{1,2}))?$/.exec(text);
    return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : null;
}

/** Hundredths of a percent as text: 1015 is `10.15`. */
export function hundredthsText(hundredths: number): string {
    return `${Math.trunc(hundredths / 100)}.${String(hundredths % 100).padStart(2, '0')}`;
}

/** A run of days on which the same amount was owed. */
export interface LateInterestPart {
    fromDay: string;
    toDay: string;
    days: number;
    owedMinor: number;
}

export interface LateInterestSegment {
    /** The half-year whose rate this is. */
    halfYear: string;
    fromDay: string;
    toDay: string;
    days: number;
    /** The bank's rate, and the yearly rate with the law's points added. */
    mainRate: string;
    yearlyRate: string;
    source: string;
    parts: LateInterestPart[];
    /** Rounded once for the whole half-year. */
    amountMinor: number;
}

export type LateInterestOutcome = 'NOT_LATE' | 'NOT_IN_EURO' | 'CALCULATED' | 'RATE_MISSING';

export interface LateInterest {
    outcome: LateInterestOutcome;
    /** Days late up to the day asked about, whether calculated or not. */
    daysLate: number;
    /** Late days before 2026, which have no figure. */
    daysNotCalculated: number;
    /** The half-years that have a rate; the others are in `missingHalfYears`. */
    segments: LateInterestSegment[];
    missingHalfYears: string[];
    /** Null unless every half-year has a rate. */
    totalMinor: number | null;
}

export interface LateInterestInput {
    /** What was owed before any of the payments below. */
    owedMinor: number;
    /** What took the debt down and when; the day itself still counts on the amount before it. */
    payments?: ReadonlyArray<{ day: string; amountMinor: number }>;
    currency: string;
    dueDay: string;
    asOfDay: string;
    rates: readonly LateInterestRate[];
}

/** The runs of days between two days on which something was owed. */
function partsOf(input: LateInterestInput, fromDay: string, toDay: string): LateInterestPart[] {
    const payments = [...(input.payments ?? [])].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
    const parts: LateInterestPart[] = [];
    let day = fromDay;
    let owed = input.owedMinor;
    for (const p of payments) {
        if (p.day >= day && day <= toDay) {
            const until = earlier(p.day, toDay);
            if (owed > 0) parts.push({ fromDay: day, toDay: until, days: daysBetween(day, until) + 1, owedMinor: owed });
            day = addDay(until, 1);
        }
        owed -= p.amountMinor;
    }
    if (day <= toDay && owed > 0) parts.push({ fromDay: day, toDay, days: daysBetween(day, toDay) + 1, owedMinor: owed });
    return parts;
}

/** The interest a late payment had earned by a day, half-year by half-year. */
export function lateInterest(input: LateInterestInput): LateInterest {
    const firstLate = addDay(input.dueDay, 1);
    const all = partsOf(input, firstLate, input.asOfDay);
    const daysLate = all.reduce((sum, p) => sum + p.days, 0);
    const none = { daysNotCalculated: 0, segments: [], missingHalfYears: [] };
    if (daysLate === 0) return { ...none, outcome: 'NOT_LATE', daysLate, totalMinor: input.currency === 'EUR' ? 0 : null };
    if (input.currency !== 'EUR') return { ...none, outcome: 'NOT_IN_EURO', daysLate, totalMinor: null };

    const segments: LateInterestSegment[] = [];
    const missingHalfYears: string[] = [];
    let counted = 0;
    const lastOwed = all[all.length - 1].toDay;
    for (let half = halfYearOf(later(firstLate, LATE_INTEREST_FIRST_DAY)); half <= lastOwed; half = nextHalfYear(half)) {
        const from = later(half, firstLate);
        const to = earlier(addDay(nextHalfYear(half), -1), input.asOfDay);
        const parts = partsOf(input, from, to);
        if (parts.length === 0) continue;
        const days = parts.reduce((sum, p) => sum + p.days, 0);
        counted += days;
        const rate = input.rates.find((r) => r.fromDay === half);
        const main = rate ? rateHundredths(rate.mainRate) : null;
        if (!rate || main === null) {
            missingHalfYears.push(half);
            continue;
        }
        const yearly = main + LATE_INTEREST_POINTS * 100;
        // Cents x days x hundredths of a percent, over 100 x 100 x 360.
        const top = parts.reduce((sum, p) => sum + BigInt(p.owedMinor) * BigInt(p.days), BigInt(0)) * BigInt(yearly);
        const under = BigInt(10_000) * BigInt(LATE_INTEREST_YEAR_DAYS);
        segments.push({
            halfYear: half, fromDay: parts[0].fromDay, toDay: parts[parts.length - 1].toDay, days,
            mainRate: hundredthsText(main), yearlyRate: hundredthsText(yearly), source: rate.source, parts,
            amountMinor: Number((top + top + under) / (under + under)),
        });
    }
    return {
        outcome: missingHalfYears.length > 0 ? 'RATE_MISSING' : 'CALCULATED',
        daysLate, daysNotCalculated: daysLate - counted, segments, missingHalfYears,
        totalMinor: missingHalfYears.length > 0 ? null : segments.reduce((sum, s) => sum + s.amountMinor, 0),
    };
}

/** What may be claimed for collecting a late payment in euro; nothing before it is late, and no figure in another currency. */
export function collectionCostMinor(interest: Pick<LateInterest, 'outcome' | 'daysLate' | 'daysNotCalculated'>): number | null {
    if (interest.outcome === 'NOT_IN_EURO') return null;
    return interest.outcome === 'NOT_LATE' ? 0 : COLLECTION_COST_EUR_MINOR;
}
