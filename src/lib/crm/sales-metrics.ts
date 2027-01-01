/**
 * CRM's sales metric dictionary (Inflect Business P11.1): the six headline
 * figures a sales manager reads, each recorded once with who answers for its
 * definition, what it counts, the time it is read at, what it is divided by,
 * what it leaves out and how fresh it is. Pure and client-safe: the usecase
 * (`usecases/crm/sales-metrics.ts`) reads the rows, this module decides the
 * shapes, the period and the arithmetic, and the report screens read the same
 * codes.
 *
 * Five rules every figure keeps:
 *  - MONEY IS PER CURRENCY. A total is a list of one total per currency, EUR
 *    first, never converted.
 *  - MISSING IS NOT ZERO. A rate or a median over nothing is NOT_ASSESSED,
 *    never 0; a figure built on a reading that is missing or stale is
 *    UNAVAILABLE, with what is known beside it, never a silent zero.
 *  - WON IS NOT CASH. Open, won and accepted value are promises. The only
 *    money received the report shows is what the books' latest reading of an
 *    issued invoice says is settled (`cash: 'SETTLED_ONLY'`).
 *  - A FIGURE IS ITS RECORDS. Each figure is computed from one where clause
 *    and its drill-down lists the records of exactly that clause, so a
 *    headline never counts a record its drill-down would not show.
 *  - WHAT A CUSTOMER PAID IS FINANCE'S. Anybody else reads how many issued
 *    invoices are paid, partly paid and unpaid, and no amount
 *    (`amounts: 'FINANCE_ONLY'`).
 */
import { endOfLocalDay, localDateOf, parseLocalDate, startOfLocalDay } from '@/lib/tasks/deadline';
import type { CrmInvoiceAmounts, CrmInvoicePaymentState } from './invoice-status';
import { formatMinorAsDecimal } from './money';

/** The version of the dictionary below; a change to a definition raises it. */
export const CRM_SALES_METRIC_DICTIONARY_VERSION = 2;

export const CRM_SALES_METRIC_IDS = [
    'open_value',
    'closed_win_rate',
    'stage_age',
    'overdue_tasks',
    'accepted_value',
    'outstanding_invoices',
] as const;
export type CrmSalesMetricId = (typeof CRM_SALES_METRIC_IDS)[number];

export function isCrmSalesMetricId(value: unknown): value is CrmSalesMetricId {
    return typeof value === 'string' && (CRM_SALES_METRIC_IDS as readonly string[]).includes(value);
}

/** A deal is idle once it has sat in one open stage this many days (stage age, and P11.3's follow-up rule). */
export const CRM_IDLE_DEAL_DAYS = 7;
/** A report period's default length, in days, ending today. */
export const CRM_METRIC_PERIOD_DEFAULT_DAYS = 90;
/** A report period's longest span, in days. */
export const CRM_METRIC_PERIOD_MAX_DAYS = 366;

export type CrmSalesMetricUnit = 'MONEY' | 'RATE' | 'DAYS' | 'COUNT';
/** Who answers for the definition. */
export type CrmSalesMetricOwner = 'SALES_LEAD' | 'FINANCE';
/**
 * Which records a figure reads, always as the caller may see them:
 *  - PIPELINE_DEALS: the deals of one pipeline (the default one unless named).
 *  - WORKSPACE_DEALS: the deals of every pipeline, or of one when named.
 *  - CRM_TASKS: CRM's tasks the caller may read.
 *  - FINANCE_OR_DEALS: every invoice for finance, the invoices of visible deals for anybody else.
 */
export type CrmSalesMetricScope = 'PIPELINE_DEALS' | 'WORKSPACE_DEALS' | 'CRM_TASKS' | 'FINANCE_OR_DEALS';
/**
 * The time a figure is read at:
 *  - NOW: the records as they are when it is read.
 *  - CLOSED_IN_PERIOD: deals whose latest close (won or lost) falls in the period.
 *  - ACCEPTANCE_RECORDED_IN_PERIOD: acceptances CRM recorded in the period.
 *  - LATEST_BALANCE_READING: each issued invoice's latest balance reading, by the source's own time.
 */
export type CrmSalesMetricTimeBasis = 'NOW' | 'CLOSED_IN_PERIOD' | 'ACCEPTANCE_RECORDED_IN_PERIOD' | 'LATEST_BALANCE_READING';
/** What a rate or a median is taken over; null for a sum or a count. */
export type CrmSalesMetricDenominator = 'CLOSED_DEALS' | 'OPEN_DEALS' | 'OPEN_TASKS' | null;
/**
 * How fresh a figure is: LIVE is read from the records at request; OBSERVED
 * depends on readings of an outside book, each with its own time, stale after
 * a day.
 */
export type CrmSalesMetricFreshness = 'LIVE' | 'OBSERVED';
/** Whether any part of the figure is money received. */
export type CrmSalesMetricCash = 'NEVER' | 'SETTLED_ONLY';
/**
 * Who is given its amounts: everybody who reads the figure, or finance alone,
 * with the others reading counts by payment state.
 */
export type CrmSalesMetricAmounts = 'EVERY_READER' | 'FINANCE_ONLY';
/** What a reopened deal, task or invoice does to the figure. */
export type CrmSalesMetricReopening =
    | 'COUNTED_WHILE_OPEN'
    | 'LEAVES_UNTIL_CLOSED_AGAIN'
    | 'AGE_RESTARTS'
    | 'ACCEPTANCE_IS_FINAL'
    | 'LATEST_READING_DECIDES';
/** What a late or corrected event does to the figure. */
export type CrmSalesMetricLateEvents =
    | 'READ_NOW'
    | 'CLOSE_TIME_IS_THE_MOVE'
    | 'COUNTED_WHEN_RECORDED'
    | 'SOURCE_TIME_DECIDES';
/** The records a figure's drill-down lists. */
export type CrmSalesMetricRecords = 'DEALS' | 'TASKS' | 'ACCEPTANCES' | 'INVOICES';
/** The filters a figure honours. */
export type CrmSalesMetricFilter = 'period' | 'pipelineId' | 'ownerUserId' | 'currency';

export const CRM_SALES_METRIC_EXCLUSIONS = [
    'WON_OR_LOST',
    'OPEN_DEAL',
    'CLOSED_OUTSIDE_PERIOD',
    'OTHER_PIPELINE',
    'PRIVATE_RECORD_OF_ANOTHER',
    'DONE_OR_CANCELLED',
    'NOT_YET_DUE',
    'DELETED',
    'NOT_ACCEPTED',
    'RECORDED_OUTSIDE_PERIOD',
    'NOT_ISSUED',
    'VOIDED',
] as const;
export type CrmSalesMetricExclusion = (typeof CRM_SALES_METRIC_EXCLUSIONS)[number];

export interface CrmSalesMetricDefinition {
    id: CrmSalesMetricId;
    unit: CrmSalesMetricUnit;
    owner: CrmSalesMetricOwner;
    scope: CrmSalesMetricScope;
    timeBasis: CrmSalesMetricTimeBasis;
    denominator: CrmSalesMetricDenominator;
    exclusions: readonly CrmSalesMetricExclusion[];
    freshness: CrmSalesMetricFreshness;
    /** Money in it is grouped per currency. */
    perCurrency: boolean;
    cash: CrmSalesMetricCash;
    amounts: CrmSalesMetricAmounts;
    reopening: CrmSalesMetricReopening;
    lateEvents: CrmSalesMetricLateEvents;
    records: CrmSalesMetricRecords;
    filters: readonly CrmSalesMetricFilter[];
}

/**
 * The dictionary. Each entry is the definition the figure is computed by;
 * docs/inflect-business/sales-metrics.md says the same in prose and a unit
 * test holds the two together.
 */
export const CRM_SALES_METRIC_DICTIONARY: Readonly<Record<CrmSalesMetricId, CrmSalesMetricDefinition>> = Object.freeze({
    open_value: {
        id: 'open_value',
        unit: 'MONEY',
        owner: 'SALES_LEAD',
        scope: 'PIPELINE_DEALS',
        timeBasis: 'NOW',
        denominator: null,
        exclusions: ['WON_OR_LOST', 'OTHER_PIPELINE', 'PRIVATE_RECORD_OF_ANOTHER'],
        freshness: 'LIVE',
        perCurrency: true,
        cash: 'NEVER',
        amounts: 'EVERY_READER',
        reopening: 'COUNTED_WHILE_OPEN',
        lateEvents: 'READ_NOW',
        records: 'DEALS',
        filters: ['pipelineId', 'ownerUserId', 'currency'],
    },
    closed_win_rate: {
        id: 'closed_win_rate',
        unit: 'RATE',
        owner: 'SALES_LEAD',
        scope: 'PIPELINE_DEALS',
        timeBasis: 'CLOSED_IN_PERIOD',
        denominator: 'CLOSED_DEALS',
        exclusions: ['OPEN_DEAL', 'CLOSED_OUTSIDE_PERIOD', 'OTHER_PIPELINE', 'PRIVATE_RECORD_OF_ANOTHER'],
        freshness: 'LIVE',
        perCurrency: true,
        cash: 'NEVER',
        amounts: 'EVERY_READER',
        reopening: 'LEAVES_UNTIL_CLOSED_AGAIN',
        lateEvents: 'CLOSE_TIME_IS_THE_MOVE',
        records: 'DEALS',
        filters: ['period', 'pipelineId', 'ownerUserId', 'currency'],
    },
    stage_age: {
        id: 'stage_age',
        unit: 'DAYS',
        owner: 'SALES_LEAD',
        scope: 'PIPELINE_DEALS',
        timeBasis: 'NOW',
        denominator: 'OPEN_DEALS',
        exclusions: ['WON_OR_LOST', 'OTHER_PIPELINE', 'PRIVATE_RECORD_OF_ANOTHER'],
        freshness: 'LIVE',
        perCurrency: false,
        cash: 'NEVER',
        amounts: 'EVERY_READER',
        reopening: 'AGE_RESTARTS',
        lateEvents: 'READ_NOW',
        records: 'DEALS',
        filters: ['pipelineId', 'ownerUserId', 'currency'],
    },
    overdue_tasks: {
        id: 'overdue_tasks',
        unit: 'COUNT',
        owner: 'SALES_LEAD',
        scope: 'CRM_TASKS',
        timeBasis: 'NOW',
        denominator: 'OPEN_TASKS',
        exclusions: ['DONE_OR_CANCELLED', 'NOT_YET_DUE', 'DELETED', 'PRIVATE_RECORD_OF_ANOTHER'],
        freshness: 'LIVE',
        perCurrency: false,
        cash: 'NEVER',
        amounts: 'EVERY_READER',
        reopening: 'COUNTED_WHILE_OPEN',
        lateEvents: 'READ_NOW',
        records: 'TASKS',
        filters: ['ownerUserId'],
    },
    accepted_value: {
        id: 'accepted_value',
        unit: 'MONEY',
        owner: 'SALES_LEAD',
        scope: 'WORKSPACE_DEALS',
        timeBasis: 'ACCEPTANCE_RECORDED_IN_PERIOD',
        denominator: null,
        exclusions: ['NOT_ACCEPTED', 'RECORDED_OUTSIDE_PERIOD', 'PRIVATE_RECORD_OF_ANOTHER'],
        freshness: 'LIVE',
        perCurrency: true,
        cash: 'NEVER',
        amounts: 'EVERY_READER',
        reopening: 'ACCEPTANCE_IS_FINAL',
        lateEvents: 'COUNTED_WHEN_RECORDED',
        records: 'ACCEPTANCES',
        filters: ['period', 'pipelineId', 'ownerUserId', 'currency'],
    },
    outstanding_invoices: {
        id: 'outstanding_invoices',
        unit: 'MONEY',
        owner: 'FINANCE',
        scope: 'FINANCE_OR_DEALS',
        timeBasis: 'LATEST_BALANCE_READING',
        denominator: null,
        exclusions: ['NOT_ISSUED', 'VOIDED', 'PRIVATE_RECORD_OF_ANOTHER'],
        freshness: 'OBSERVED',
        perCurrency: true,
        cash: 'SETTLED_ONLY',
        amounts: 'FINANCE_ONLY',
        reopening: 'LATEST_READING_DECIDES',
        lateEvents: 'SOURCE_TIME_DECIDES',
        records: 'INVOICES',
        filters: ['pipelineId', 'ownerUserId', 'currency'],
    },
});

/** One currency's count and sum; the same shape as the pipeline report's. */
export interface CrmMetricMoneyTotal {
    currency: string;
    count: number;
    /** Minor units, as decimal digits: a total may pass what a number holds exactly. */
    sumMinor: string;
    /** Major units, e.g. `"9450.00"`. */
    sum: string;
}

/**
 * AVAILABLE: the figure stands. NOT_ASSESSED: a rate or a median over nothing.
 * UNAVAILABLE: a reading it needs is missing or stale, or there were more
 * records than a report reads; what is known is still given beside it.
 */
export type CrmMetricState = 'AVAILABLE' | 'NOT_ASSESSED' | 'UNAVAILABLE';
export type CrmMetricUnavailableReason = 'BALANCE_NOT_OBSERVED' | 'BALANCE_STALE' | 'TOO_MANY_RECORDS';

/** The order totals are listed in: EUR first, then by code. */
export function compareCurrencies(a: string, b: string): number {
    if (a === b) return 0;
    if (a === 'EUR') return -1;
    if (b === 'EUR') return 1;
    return a < b ? -1 : 1;
}

/** Sum amounts per currency, in integer minor units, never converted. */
export class MoneyByCurrency {
    private readonly m = new Map<string, { count: number; sum: bigint }>();

    add(currency: string, amountMinor: number | bigint, count = 1): void {
        const t = this.m.get(currency) ?? { count: 0, sum: BigInt(0) };
        t.count += count;
        t.sum += BigInt(amountMinor);
        this.m.set(currency, t);
    }

    get size(): number {
        return this.m.size;
    }

    totals(): CrmMetricMoneyTotal[] {
        return [...this.m.entries()]
            .sort(([a], [b]) => compareCurrencies(a, b))
            .map(([currency, t]) => ({ currency, count: t.count, sumMinor: t.sum.toString(), sum: formatMinorAsDecimal(t.sum, currency) }));
    }
}

/** A share in basis points (10,000 = all), rounded half up; null when there is nothing to divide by. */
export function basisPointsOf(numerator: number, denominator: number): number | null {
    if (!Number.isFinite(denominator) || denominator <= 0) return null;
    return Math.floor((numerator * 10_000 * 2 + denominator) / (denominator * 2));
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole and part days, to one decimal place. */
export function daysOf(ms: number): number {
    return Math.round((ms / DAY_MS) * 10) / 10;
}

/** The median of some numbers; null for none. */
export function medianOf(values: readonly number[]): number | null {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** A report period: two calendar days in a zone, both included. */
export interface CrmMetricPeriod {
    /** `YYYY-MM-DD`. */
    from: string;
    to: string;
    timeZone: string;
    /** The first instant of `from` and the last of `to`, in the zone. */
    start: Date;
    end: Date;
}

export type CrmMetricPeriodRefusal = 'DAY_INVALID' | 'DAYS_INVALID' | 'ORDER' | 'TOO_LONG';

function dayNumber(day: string): number {
    const p = parseLocalDate(day)!;
    return Math.round(Date.UTC(p.year, p.month - 1, p.day) / DAY_MS);
}

function shiftDay(day: string, days: number): string {
    const p = parseLocalDate(day)!;
    return new Date(Date.UTC(p.year, p.month - 1, p.day + days)).toISOString().slice(0, 10);
}

/**
 * The period a report asks for, read in a zone. Absent days: the last `days`
 * (default `CRM_METRIC_PERIOD_DEFAULT_DAYS`) days ending today, so a saved
 * "last 30 days" stays relative; one day given: that length before or after
 * it; both days given: those, whatever `days` says. A length that is not a
 * whole number from 1 to `CRM_METRIC_PERIOD_MAX_DAYS`, a period starting
 * after it ends, or one longer than that, is refused.
 */
export function resolveMetricPeriod(
    asked: { from?: string | null; to?: string | null; days?: number | null },
    timeZone: string,
    now: Date,
): { period: CrmMetricPeriod } | { refusal: CrmMetricPeriodRefusal } {
    const from = asked.from || null;
    const to = asked.to || null;
    if ((from !== null && !parseLocalDate(from)) || (to !== null && !parseLocalDate(to))) return { refusal: 'DAY_INVALID' };
    const days = asked.days ?? CRM_METRIC_PERIOD_DEFAULT_DAYS;
    if (!Number.isInteger(days) || days < 1 || days > CRM_METRIC_PERIOD_MAX_DAYS) return { refusal: 'DAYS_INVALID' };
    const span = days - 1;
    const end = to ?? (from !== null ? shiftDay(from, span) : localDateOf(now, timeZone));
    const start = from ?? shiftDay(end, -span);
    if (dayNumber(start) > dayNumber(end)) return { refusal: 'ORDER' };
    if (dayNumber(end) - dayNumber(start) + 1 > CRM_METRIC_PERIOD_MAX_DAYS) return { refusal: 'TOO_LONG' };
    return {
        period: { from: start, to: end, timeZone, start: startOfLocalDay(start, timeZone), end: endOfLocalDay(end, timeZone) },
    };
}

/** When a figure was read and the latest change among the records it read. */
export interface CrmMetricFreshness {
    computedAt: Date;
    sourceLatestAt: Date | null;
}

export interface CrmOpenValueMetric {
    state: CrmMetricState;
    count: number;
    totals: CrmMetricMoneyTotal[];
    freshness: CrmMetricFreshness;
}

export interface CrmWinRateByCurrency {
    currency: string;
    won: number;
    lost: number;
    /** Won count over closed count, in basis points. */
    rateBp: number;
    wonSumMinor: string;
    wonSum: string;
}

export interface CrmClosedWinRateMetric {
    state: CrmMetricState;
    closed: number;
    won: number;
    lost: number;
    /** Won count over closed count, in basis points; null (NOT_ASSESSED) when nothing closed. */
    rateBp: number | null;
    wonTotals: CrmMetricMoneyTotal[];
    lostTotals: CrmMetricMoneyTotal[];
    byCurrency: CrmWinRateByCurrency[];
    /** Deals moved out of won or lost back to an open stage in the period. */
    reopened: number;
    /** Stage changes in the period that corrected an earlier one. */
    corrections: number;
    freshness: CrmMetricFreshness;
}

export interface CrmStageAgeRow {
    stageId: string;
    name: string;
    count: number;
    /** Null (not assessed) for a stage holding no deal. */
    medianDays: number | null;
    oldestDays: number | null;
    /** Deals in the stage at least `CRM_IDLE_DEAL_DAYS` days. */
    idle: number;
}

export interface CrmStageAgeMetric {
    state: CrmMetricState;
    reason?: CrmMetricUnavailableReason;
    count: number;
    medianDays: number | null;
    idle: number;
    stages: CrmStageAgeRow[];
    freshness: CrmMetricFreshness;
}

export interface CrmOverdueTasksMetric {
    state: CrmMetricState;
    overdue: number;
    open: number;
    /** Overdue over open, in basis points; null when nothing is open. */
    shareBp: number | null;
    freshness: CrmMetricFreshness;
}

export interface CrmAcceptedValueMetric {
    state: CrmMetricState;
    count: number;
    totals: CrmMetricMoneyTotal[];
    /** Acceptances recorded in the period that the customer gave before it began. */
    late: number;
    freshness: CrmMetricFreshness;
}

export interface CrmOutstandingInvoicesMetric {
    state: CrmMetricState;
    reason?: CrmMetricUnavailableReason;
    /** Issued invoices read (voided included). */
    issued: number;
    /** `FINANCE_ONLY`: the reader is not finance, so every total below is null, never an empty list. */
    amounts: CrmInvoiceAmounts;
    /** The currencies of the invoices read, EUR first: codes for the currency filter, given to every reader. */
    currencies: string[];
    /** Unpaid, from current readings of invoices still unpaid or part paid. */
    outstanding: CrmMetricMoneyTotal[] | null;
    /** Settled, from current readings: the only money received in the report. */
    settled: CrmMetricMoneyTotal[] | null;
    /** Invoices whose current reading says nothing, part or all of it is paid. */
    unpaid: number;
    partlyPaid: number;
    paid: number;
    voided: number;
    /** Issued invoices with no balance reading at all: their gross, owed or not, is unknown. */
    notObserved: { count: number; gross: CrmMetricMoneyTotal[] | null };
    /** Issued invoices whose latest reading is older than a day. */
    stale: { count: number; oldestAsOf: Date | null };
    freshness: CrmMetricFreshness;
}

export interface CrmSalesMetrics {
    dictionaryVersion: number;
    period: CrmMetricPeriod;
    filters: { pipelineId: string; pipelineNamed: boolean; ownerUserId: string | null; currency: string | null };
    computedAt: Date;
    metrics: {
        open_value: CrmOpenValueMetric;
        closed_win_rate: CrmClosedWinRateMetric;
        stage_age: CrmStageAgeMetric;
        overdue_tasks: CrmOverdueTasksMetric;
        accepted_value: CrmAcceptedValueMetric;
        outstanding_invoices: CrmOutstandingInvoicesMetric;
    };
}

/** How one issued invoice counts in the outstanding figure. */
export type CrmInvoiceMetricStanding = 'OUTSTANDING' | 'PAID' | 'VOID' | 'NOT_OBSERVED' | 'STALE';

/** The standing of an issued invoice from its void and payment readings. */
export function invoiceStandingOf(dim: {
    void: { state: 'VOID' | 'NOT_VOID' };
    payment: { state: CrmInvoicePaymentState; stale: boolean };
}): CrmInvoiceMetricStanding {
    if (dim.void.state === 'VOID') return 'VOID';
    if (dim.payment.state === 'NOT_OBSERVED') return 'NOT_OBSERVED';
    if (dim.payment.stale) return 'STALE';
    return dim.payment.state === 'PAID' ? 'PAID' : 'OUTSTANDING';
}

/**
 * The outstanding figure's state: unavailable while any issued invoice has no
 * reading, or only a stale one, since its owed amount is then unknown.
 */
export function outstandingStateOf(notObserved: number, stale: number): { state: CrmMetricState; reason?: CrmMetricUnavailableReason } {
    if (notObserved > 0) return { state: 'UNAVAILABLE', reason: 'BALANCE_NOT_OBSERVED' };
    if (stale > 0) return { state: 'UNAVAILABLE', reason: 'BALANCE_STALE' };
    return { state: 'AVAILABLE' };
}
