/**
 * Open and started items now, and the items completed and created in a window:
 * `?from=&to=` and the list's filters. The route asks `pm_analytics.view`; the
 * usecase asks the module gate and the key again, and project visibility
 * narrows every read. (Islestone module A22a; Islestone's route of the same
 * path, same licensor.)
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getAnalyticsCounts } from '@/app-layer/usecases/pm/analytics';
import { CountsQuerySchema, parseAnalyticsQuery } from '@/app-layer/schemas/pm/analytics.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_analytics.view', async (req: NextRequest, _args, ctx) => {
        const { filters } = parseAnalyticsQuery(req.nextUrl.searchParams, CountsQuerySchema);
        return jsonResponse(await getAnalyticsCounts(ctx, filters));
    }),
);
