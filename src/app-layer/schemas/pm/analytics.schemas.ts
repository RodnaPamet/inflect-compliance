/**
 * The analytics reads' query parameters (Islestone module A22; Islestone's
 * `lib/schemas/analytics.ts`, same licensor): the list's filters
 * (`WorkItemQuerySchema`), the window, and each read's own choice. The usecase
 * checks the window's span (400 `ANALYTICS_RANGE`).
 */
import { z } from 'zod';

import type { ForecastHistoryWeeks } from '@/app-layer/domain/pm/forecast/sample';
import { FORECAST_BASED_ON } from '@/lib/pm/analytics/types';

import { CalendarWindowSchema, splitListQuery, WorkItemQuerySchema } from './work-item.schemas';

/** Each read's own choice, beside the filters and the window. */
export const CountsQuerySchema = z.object({}).strict();
export const ThroughputQuerySchema = z.object({ bin: z.enum(['day', 'week']).optional() }).strict();
export const DurationsQuerySchema = z.object({ measure: z.enum(['cycle', 'lead']).optional() }).strict();
export const FlowQuerySchema = z.object({ burnUp: z.enum(['0', '1']).optional(), measure: z.enum(['items', 'points', 'hours']).optional() }).strict();
/** Time waiting (A22b) takes the filters and the window alone. */
export const WaitingQuerySchema = z.object({}).strict();
/**
 * A forecast's own choices (A23a; Islestone's decisions 318, 321 and 322): the
 * history's window, the share of its throughput assumed, whose completions
 * feed it, and (with `basedOn=projects`) a subset of the scope's projects. It
 * takes no window: a forecast reads its own.
 */
export const ForecastQuerySchema = z
    .object({
        historyWeeks: z.enum(['4', '8', '12', '26']).optional(),
        share: z.enum(['25', '50', '75', '100']).optional(),
        basedOn: z.enum(FORECAST_BASED_ON).optional(),
        historyProjectIds: z
            .string()
            .max(4000)
            .regex(/^[A-Za-z0-9_-]+(,[A-Za-z0-9_-]+)*$/)
            .optional(),
        /** `0`: without the scope's own record (how its earlier forecasts held). It is some fifty forecasts, and a summary does not show it. */
        record: z.enum(['0', '1']).optional(),
    })
    .strict();

/**
 * A query string split into the read's own parameters (`own` knows them) and
 * the rest: the list's filters, with the read's window among them.
 */
function splitAnalyticsQuery<S extends z.ZodRawShape>(params: URLSearchParams, own: z.ZodObject<S>) {
    const { rest, customFields } = splitListQuery(params);
    const mine: Record<string, string> = {};
    const list: Record<string, string> = {};
    for (const [key, value] of Object.entries(rest)) (key in own.shape ? mine : list)[key] = value;
    return { mine, list, customFields };
}

/** The list's filters, without its order, page size and cursor: they do not apply to a measure. A parameter the list does not know is refused, never ignored. */
function filtersOf(list: Record<string, string>) {
    const { order: _order, dir: _dir, limit: _limit, cursor: _cursor, ...filters } = WorkItemQuerySchema.parse(list);
    return filters;
}

/** A read's query string: the list's filters and the window, as the calendar route reads them, and the read's own parameters by `own`. */
export function parseAnalyticsQuery<S extends z.ZodRawShape>(params: URLSearchParams, own: z.ZodObject<S>) {
    const { mine, list, customFields } = splitAnalyticsQuery(params, own);
    const { from, to, ...rest } = list;
    const window = CalendarWindowSchema.parse({ from, to });
    return { filters: { ...filtersOf(rest), ...window, customFields }, own: own.parse(mine) };
}

/** The forecast's query string: the list's filters and its own choices. It has no window, and one is refused. */
export function parseForecastQuery(params: URLSearchParams) {
    const { mine, list, customFields } = splitAnalyticsQuery(params, ForecastQuerySchema);
    const { historyWeeks, share, basedOn, historyProjectIds, record } = ForecastQuerySchema.parse(mine);
    return {
        ...filtersOf(list),
        customFields,
        historyWeeks: historyWeeks ? (Number(historyWeeks) as ForecastHistoryWeeks) : undefined,
        share: share ? Number(share) : undefined,
        basedOn,
        historyProjectIds: historyProjectIds?.split(','),
        record: record !== '0',
    };
}
