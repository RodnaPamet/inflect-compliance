/**
 * The analytics reads' query parameters (Islestone module A22; Islestone's
 * `lib/schemas/analytics.ts`, same licensor): the list's filters
 * (`WorkItemQuerySchema`), the window, and each read's own choice. The usecase
 * checks the window's span (400 `ANALYTICS_RANGE`).
 */
import { z } from 'zod';

import { CalendarWindowSchema, splitListQuery, WorkItemQuerySchema } from './work-item.schemas';

/** Each read's own choice, beside the filters and the window. */
export const CountsQuerySchema = z.object({}).strict();
export const ThroughputQuerySchema = z.object({ bin: z.enum(['day', 'week']).optional() }).strict();
export const DurationsQuerySchema = z.object({ measure: z.enum(['cycle', 'lead']).optional() }).strict();
export const FlowQuerySchema = z.object({ burnUp: z.enum(['0', '1']).optional(), measure: z.enum(['items', 'points', 'hours']).optional() }).strict();
/** Time waiting (A22b) takes the filters and the window alone. */
export const WaitingQuerySchema = z.object({}).strict();

/**
 * A read's query string: the list's filters and the window, as the calendar
 * route reads them (the list's order, page size and cursor do not apply), and
 * the read's own parameters by `own`. A parameter none of them knows is
 * refused, never ignored.
 */
export function parseAnalyticsQuery<S extends z.ZodRawShape>(params: URLSearchParams, own: z.ZodObject<S>) {
    const { rest, customFields } = splitListQuery(params);
    const { from, to, ...others } = rest;
    const mine: Record<string, string> = {};
    const list: Record<string, string> = {};
    for (const [key, value] of Object.entries(others)) (key in own.shape ? mine : list)[key] = value;
    const window = CalendarWindowSchema.parse({ from, to });
    const { order: _order, dir: _dir, limit: _limit, cursor: _cursor, ...filters } = WorkItemQuerySchema.parse(list);
    return { filters: { ...filters, ...window, customFields }, own: own.parse(mine) };
}
