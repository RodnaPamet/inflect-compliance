/**
 * Items completed per day or ISO week of a window of at most 366 days
 * (`?from=&to=&bin=day|week` and the list's filters), from the transition
 * record; more than 50,000 completions is a 422 `ANALYTICS_TOO_LARGE` with the
 * count. The route asks `pm_analytics.view`; the
 * usecase asks the module gate and the key again, and project visibility
 * narrows every read. (Islestone module A22a; Islestone's route of the same
 * path, same licensor.)
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getThroughput } from '@/app-layer/usecases/pm/analytics';
import { ThroughputQuerySchema, parseAnalyticsQuery } from '@/app-layer/schemas/pm/analytics.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_analytics.view', async (req: NextRequest, _args, ctx) => {
        const { filters, own } = parseAnalyticsQuery(req.nextUrl.searchParams, ThroughputQuerySchema);
        return jsonResponse(await getThroughput(ctx, { ...filters, bin: own.bin }));
    }),
);
