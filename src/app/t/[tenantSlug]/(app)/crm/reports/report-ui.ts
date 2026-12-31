/**
 * What CRM's sales report screen shares between its server page and its
 * client island (Inflect Business P11.2): the report's query as the URL
 * carries it, the API paths the figures, their records and their exports are
 * read from (the SAME query for all three, so a headline drills into its own
 * rows), the period presets a person can save, and the report's wire shape
 * (dates as ISO strings, as the API returns them).
 *
 * Pure, so the server page and the browser read one definition.
 */
import type {
    CrmMetricAcceptanceRecord,
    CrmMetricDealRecord,
    CrmMetricInvoiceRecord,
    CrmSalesMetricRecordPage,
} from '@/app-layer/usecases/crm/sales-metrics';
import type { CrmTaskListItem } from '@/app-layer/usecases/crm/tasks';
import {
    CRM_METRIC_PERIOD_MAX_DAYS,
    CRM_SALES_METRIC_DICTIONARY,
    isCrmSalesMetricId,
    type CrmSalesMetricId,
    type CrmSalesMetrics,
} from '@/lib/crm/sales-metrics';
import type { Wire } from '../quotes/quote-ui';

export type CrmSalesReportRow = Wire<CrmSalesMetrics>;
export type CrmMetricDealRecordRow = Wire<CrmMetricDealRecord>;
export type CrmMetricTaskRecordRow = Wire<CrmTaskListItem>;
export type CrmMetricAcceptanceRecordRow = Wire<CrmMetricAcceptanceRecord>;
export type CrmMetricInvoiceRecordRow = Wire<CrmMetricInvoiceRecord>;
export type CrmMetricRecordPageRow = Wire<CrmSalesMetricRecordPage>;
export type CrmMetricRecordRow =
    | CrmMetricDealRecordRow
    | CrmMetricTaskRecordRow
    | CrmMetricAcceptanceRecordRow
    | CrmMetricInvoiceRecordRow;

/** Relative periods, so a saved "last 30 days" is the last 30 days whenever it is opened. */
export const REPORT_PERIOD_PRESETS = { last30: 30, last90: 90, last365: 365 } as const;
export type ReportPeriodPreset = keyof typeof REPORT_PERIOD_PRESETS;
export const REPORT_DEFAULT_PRESET: ReportPeriodPreset = 'last90';

export function isReportPeriodPreset(value: unknown): value is ReportPeriodPreset {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(REPORT_PERIOD_PRESETS, value);
}

/** What the report screen asks for. `owner` is a member's id, `me` or `none`; absent: everybody. */
export interface CrmReportQuery {
    /** A preset, or `custom` with both days. */
    period: ReportPeriodPreset | 'custom';
    from?: string;
    to?: string;
    owner?: string;
    pipeline?: string;
    currency?: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const CURRENCY = /^[A-Z]{3}$/;

/** A query from the URL's text: anything the report does not read is dropped, never passed on. */
export function reportQueryOf(raw: {
    period?: string | null;
    from?: string | null;
    to?: string | null;
    owner?: string | null;
    pipeline?: string | null;
    currency?: string | null;
}): CrmReportQuery {
    const custom = raw.from && raw.to && DAY.test(raw.from) && DAY.test(raw.to);
    const q: CrmReportQuery = custom
        ? { period: 'custom', from: raw.from!, to: raw.to! }
        : { period: isReportPeriodPreset(raw.period) ? raw.period : REPORT_DEFAULT_PRESET };
    if (raw.owner && ID.test(raw.owner)) q.owner = raw.owner;
    if (raw.pipeline && ID.test(raw.pipeline)) q.pipeline = raw.pipeline;
    const currency = raw.currency?.toUpperCase();
    if (currency && CURRENCY.test(currency)) q.currency = currency;
    return q;
}

/** True when the URL named any of the filters a person may save (the period or the owner). */
export function namesSavedFilters(raw: { period?: string | null; from?: string | null; to?: string | null; owner?: string | null }): boolean {
    return Boolean(raw.period || raw.from || raw.to || raw.owner);
}

/** The usecase's query for the screen's: the API reads exactly this. */
export function metricsApiQuery(q: CrmReportQuery): {
    from?: string;
    to?: string;
    days?: number;
    ownerUserId?: string;
    pipelineId?: string;
    currency?: string;
} {
    return {
        ...(q.period === 'custom' ? { from: q.from, to: q.to } : { days: REPORT_PERIOD_PRESETS[q.period] }),
        ...(q.owner ? { ownerUserId: q.owner } : {}),
        ...(q.pipeline ? { pipelineId: q.pipeline } : {}),
        ...(q.currency ? { currency: q.currency } : {}),
    };
}

function apiParams(q: CrmReportQuery): URLSearchParams {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(metricsApiQuery(q))) {
        if (value !== undefined) params.set(key, String(value));
    }
    return params;
}

/** Every figure. */
export function metricsPath(q: CrmReportQuery): string {
    return `/crm/reports/metrics?${apiParams(q).toString()}`;
}

/** One figure's records, the first page. */
export function recordsPath(metricId: CrmSalesMetricId, q: CrmReportQuery): string {
    const params = apiParams(q);
    params.set('limit', String(REPORT_RECORDS_PAGE_SIZE));
    return `/crm/reports/metrics/${metricId}/records?${params.toString()}`;
}

export const REPORT_RECORDS_PAGE_SIZE = 50;

export function recordsPageAfter(metricId: CrmSalesMetricId, q: CrmReportQuery, cursor: string): string {
    return `${recordsPath(metricId, q)}&cursor=${encodeURIComponent(cursor)}`;
}

/** One figure's records as CSV: the same rows the drill-down shows. */
export function exportPath(metricId: CrmSalesMetricId, q: CrmReportQuery): string {
    return `/crm/reports/metrics/${metricId}/export?${apiParams(q).toString()}`;
}

/** The page's own URL query for a report and the open drill-down. */
export function reportSearch(q: CrmReportQuery, metric: CrmSalesMetricId | null): string {
    const params = new URLSearchParams();
    if (q.period === 'custom') {
        params.set('from', q.from ?? '');
        params.set('to', q.to ?? '');
    } else if (q.period !== REPORT_DEFAULT_PRESET) params.set('period', q.period);
    if (q.owner) params.set('owner', q.owner);
    if (q.pipeline) params.set('pipeline', q.pipeline);
    if (q.currency) params.set('currency', q.currency);
    if (metric) params.set('metric', metric);
    const text = params.toString();
    return text ? `?${text}` : '';
}

export function metricOf(raw: string | null | undefined): CrmSalesMetricId | null {
    return isCrmSalesMetricId(raw) ? raw : null;
}

/** What a person's report remembers between visits: the period and whose records. */
export interface SavedReportFilters {
    period: ReportPeriodPreset | 'custom';
    from?: string;
    to?: string;
    owner?: string;
}

export function savedFiltersOf(q: CrmReportQuery): SavedReportFilters {
    return {
        period: q.period,
        ...(q.period === 'custom' ? { from: q.from, to: q.to } : {}),
        ...(q.owner ? { owner: q.owner } : {}),
    };
}

/** A saved choice read back, through the URL's own reader, so storage cannot widen what the report takes. */
export function restoredQuery(current: CrmReportQuery, saved: unknown): CrmReportQuery | null {
    if (!saved || typeof saved !== 'object') return null;
    const s = saved as Record<string, unknown>;
    const text = (v: unknown) => (typeof v === 'string' ? v : null);
    const read = reportQueryOf({
        period: text(s.period),
        from: text(s.from),
        to: text(s.to),
        owner: text(s.owner),
    });
    return {
        ...read,
        ...(current.pipeline ? { pipeline: current.pipeline } : {}),
        ...(current.currency ? { currency: current.currency } : {}),
    };
}

/** The length a custom period may span, as the usecase checks it (both days included). */
export const REPORT_MAX_DAYS = CRM_METRIC_PERIOD_MAX_DAYS;

/** Why two days are not a period the report reads, before asking the server; null when they are. */
export function customPeriodRefusal(from: string, to: string): 'DAY_INVALID' | 'ORDER' | 'TOO_LONG' | null {
    if (!DAY.test(from) || !DAY.test(to)) return 'DAY_INVALID';
    const a = Date.parse(`${from}T00:00:00Z`);
    const b = Date.parse(`${to}T00:00:00Z`);
    if (Number.isNaN(a) || Number.isNaN(b)) return 'DAY_INVALID';
    if (a > b) return 'ORDER';
    return Math.round((b - a) / 86_400_000) + 1 > REPORT_MAX_DAYS ? 'TOO_LONG' : null;
}

/** A deal on the board, opened beside it. */
export function dealLinkOf(pipelineId: string, dealId: string): string {
    return `crm/deals?${new URLSearchParams({ pipeline: pipelineId, deal: dealId }).toString()}`;
}

/**
 * Where else a figure's records are worked: the deal board for open value
 * and stage age, CRM's overdue task list for overdue tasks. The same owner,
 * pipeline and currency; a figure with no such list has none.
 */
export function listLinkOf(
    metricId: CrmSalesMetricId,
    report: Pick<CrmSalesReportRow, 'filters'>,
): string | null {
    const f = report.filters;
    if (metricId === 'open_value' || metricId === 'stage_age') {
        const params = new URLSearchParams({ pipeline: f.pipelineId, outcome: 'open' });
        if (f.ownerUserId) params.set('owner', f.ownerUserId);
        if (f.currency) params.set('currency', f.currency);
        return `crm/deals?${params.toString()}`;
    }
    if (metricId === 'overdue_tasks') {
        const who = f.ownerUserId === null ? 'team' : f.ownerUserId === 'none' ? 'unassigned' : f.ownerUserId;
        return `crm/tasks?${new URLSearchParams({ when: 'overdue', who }).toString()}`;
    }
    return null;
}

/** The kind of rows a figure drills into, from the dictionary. */
export function recordsKindOf(metricId: CrmSalesMetricId) {
    return CRM_SALES_METRIC_DICTIONARY[metricId].records;
}

/** A share in basis points as a percentage, one decimal at most. */
export function formatShare(bp: number, locale: string): string {
    return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(bp / 10_000);
}

/** Days, one decimal at most, as a number a plural message formats in the reader's locale. */
export function roundDays(days: number): number {
    return Math.round(days * 10) / 10;
}

/** Every currency the report's money is in, EUR first, so the currency filter offers what is there. */
export function currenciesOf(report: CrmSalesReportRow): string[] {
    const m = report.metrics;
    const all = new Set<string>();
    for (const list of [
        m.open_value.totals,
        m.closed_win_rate.wonTotals,
        m.closed_win_rate.lostTotals,
        m.accepted_value.totals,
        m.outstanding_invoices.outstanding,
        m.outstanding_invoices.settled,
        m.outstanding_invoices.notObserved.gross,
    ]) {
        for (const t of list ?? []) all.add(t.currency);
    }
    return [...all].sort((a, b) => (a === b ? 0 : a === 'EUR' ? -1 : b === 'EUR' ? 1 : a < b ? -1 : 1));
}
