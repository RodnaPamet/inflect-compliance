/**
 * The PM module's billable rates and Time totals (Islestone module A20b;
 * Islestone's `src/lib/time/totals.ts`, same licensor; its ADR 0012 §6 and
 * owner decisions 271 to 274): the limits and the shapes the routes answer,
 * shared by the usecases, the input schemas and the pages.
 *
 *   - Money is seen only by holders of `pm_time.rates` (decision 274): every
 *     amount and rate below is absent (`null`) for anyone else, their own
 *     time included.
 *   - Time totals group finished entries by project, person, item or week
 *     over a window of at most 366 days.
 *
 * Client-safe and pure.
 */
import type { RateLevel } from '@/app-layer/domain/pm/billable-rate';

export const TIME_TOTALS_LIMITS = {
    /** The longest window, in days counting both ends (400 `TIME_RANGE`). */
    rangeDays: 366,
    /** The most groups a totals read returns; more is 422 `TIME_TOTALS_TOO_LARGE`, never cut. */
    groupsMax: 2_000,
    /** The most approved weeks read to price an answer; more is 422 `TIME_TOTALS_TOO_LARGE`. */
    approvedWeeksMax: 100_000,
    /** The most rate rows read for an answer; more is 422 `BILLABLE_RATES_TOO_MANY`. */
    rateRowsMax: 10_000,
    /** The most entries an export writes; more is 422 `TIME_EXPORT_TOO_LARGE`, never cut. */
    exportRowsMax: 50_000,
} as const;

export const TIME_TOTALS_GROUPS = ['project', 'person', 'item', 'week'] as const;
export type TimeTotalsGroupBy = (typeof TIME_TOTALS_GROUPS)[number];

/** Time totals' filter. Dates `YYYY-MM-DD`, both ends included. */
export interface TimeTotalsFilter {
    from: string;
    to: string;
    projectId?: string;
    userId?: string;
    billable?: boolean;
}

/** What one group is: its label parts, as the page shows them. */
export type TimeTotalsSubject =
    /** `teamId` is null on a tombstone: a purged project its time still names. */
    | { kind: 'project'; projectId: string; name: string; keyPrefix: string; teamId: string | null; deleted: boolean }
    | { kind: 'person'; userId: string; name: string | null }
    | { kind: 'item'; item: { kind: 'visible'; id: string; key: string; title: string } | { kind: 'deleted' } | { kind: 'hidden' } }
    | { kind: 'week'; weekStart: string };

export interface TimeTotalsGroup {
    /** Stable within one answer: the group's id or date. */
    key: string;
    subject: TimeTotalsSubject;
    minutes: number;
    billableMinutes: number;
    entries: number;
    /** Minor units (`pm_time.rates` only); null otherwise. */
    amountMinor: number | null;
    /** Billable minutes with no rate (`pm_time.rates` only): "No rate" for that part. */
    noRateMinutes: number | null;
}

export interface TimeTotalsData {
    filter: TimeTotalsFilter;
    groupBy: TimeTotalsGroupBy;
    groups: TimeTotalsGroup[];
    total: { minutes: number; billableMinutes: number; entries: number; amountMinor: number | null; noRateMinutes: number | null };
    /** The workspace's currency, for a rates holder; null otherwise or when unset. */
    currency: string | null;
    viewer: {
        /** Sees amounts (`pm_time.rates`, decision 274). */
        rates: boolean;
    };
}

/** One rate row as the routes answer it (`pm_time.rates` only). */
export interface BillableRateData {
    id: string;
    level: RateLevel;
    projectId: string | null;
    userId: string | null;
    hourlyRateMinor: number | null;
    effectiveFrom: string;
    createdAt: string;
    /** A row whose date has not come yet may be removed. */
    removable: boolean;
}

/** Every rate of the workspace, the settings and project pages' one read (`GET /billable-rates`). */
export interface BillableRatesData {
    currency: string | null;
    rates: BillableRateData[];
    /** Today in `NOTIFICATIONS_TZ`: a row dated after it may be removed. */
    today: string;
}
