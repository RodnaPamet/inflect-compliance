/**
 * The forecast: the dates by which a scope's open items are 50, 85 and 95
 * percent likely to be done, the chance by its due date, the distribution and
 * the scope's own record, over the list's filters
 * (`?historyWeeks=4|8|12|26&share=25|50|75|100&basedOn=projects|team|workspace&historyProjectIds=&record=0`,
 * without the record with `record=0`);
 * or a refusal with its counts, as a 200, never a date. 400 `FORECAST_HISTORY`
 * for a history the scope does not have, 422 `ANALYTICS_TOO_LARGE` above
 * 50,000 completions in it. The route asks `pm_analytics.view`; the usecase
 * asks the module gate and the key again, and project visibility narrows
 * every read. (Islestone module A23a; Islestone's route of the same path,
 * same licensor.)
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getForecast } from '@/app-layer/usecases/pm/analytics-forecast';
import { parseForecastQuery } from '@/app-layer/schemas/pm/analytics.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_analytics.view', async (req: NextRequest, _args, ctx) => jsonResponse(await getForecast(ctx, parseForecastQuery(req.nextUrl.searchParams)))),
);
