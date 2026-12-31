'use client';

/**
 * The forecast's read (Islestone module A23c; Islestone's
 * `components/analytics/data/use-forecast.ts`, sub-phase 3.6c, same licensor):
 * `GET /pm/analytics/forecast` with the list's filters (its order does not
 * apply) and the forecast's own choices. A refusal is an answer (a 200 with
 * `refused`); a 422 `ANALYTICS_TOO_LARGE` is never retried, and `tooLarge`
 * carries the count.
 */
import { listQueryString, normaliseFilters, type WorkItemListFilters } from '@/components/pm/work-items/data/list-filters';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { ForecastBasedOn, ForecastResponse } from '@/lib/pm/analytics/types';

import { tooLargeOf, type AnalyticsRead } from '../use-analytics';

/** What a person may change about a forecast (Islestone's decisions 318, 321 and 322); unset is the server's default. */
export interface ForecastChoices {
    historyWeeks?: 4 | 8 | 12 | 26;
    share?: 25 | 50 | 75 | 100;
    basedOn?: ForecastBasedOn;
    /** With `basedOn: 'projects'`: a subset of the scope's projects. */
    historyProjectIds?: readonly string[];
}

/** The forecast's tenant-relative path: equal filters and choices are one read. `record`: with how the scope's earlier forecasts held. */
export function forecastPath(filters: WorkItemListFilters, choices: ForecastChoices = {}, { record = false }: { record?: boolean } = {}): string {
    const { order: _order, dir: _dir, ...rest } = normaliseFilters(filters);
    void _order;
    void _dir;
    return `/pm/analytics/forecast?${listQueryString(rest, {
        historyWeeks: choices.historyWeeks ? String(choices.historyWeeks) : undefined,
        share: choices.share ? String(choices.share) : undefined,
        basedOn: choices.basedOn,
        historyProjectIds: choices.historyProjectIds && choices.historyProjectIds.length > 0 ? [...choices.historyProjectIds].sort().join(',') : undefined,
        record: record ? '1' : undefined,
    })}`;
}

export function useForecast(filters: WorkItemListFilters, choices: ForecastChoices = {}, asked: { record?: boolean } = {}): AnalyticsRead<ForecastResponse> {
    const { data, error, isLoading } = useTenantSWR<ForecastResponse>(forecastPath(filters, choices, asked), {
        // A new scope's failure must never show the previous scope's dates.
        keepPreviousData: false,
        shouldRetryOnError: (err: unknown) => tooLargeOf(err) === null,
    });
    const tooLarge = tooLargeOf(error);
    return { data: tooLarge ? undefined : data, isLoading, error: tooLarge ? undefined : (error as Error | undefined), tooLarge };
}
