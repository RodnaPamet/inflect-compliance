/**
 * Time waiting: `?from=&to=` and the list's filters. The route asks
 * `pm_analytics.view`; the usecase asks the module gate and the key again,
 * and answers the caller's own row, with the totals and every person's row
 * only for `pm_analytics.people` (absent otherwise). At most 20,000 items
 * followed (422 `ANALYTICS_TOO_LARGE`). (Islestone module A22b; Islestone's
 * route of the same path, same licensor.)
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getTimeWaiting } from '@/app-layer/usecases/pm/analytics-waiting';
import { WaitingQuerySchema, parseAnalyticsQuery } from '@/app-layer/schemas/pm/analytics.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_analytics.view', async (req: NextRequest, _args, ctx) => {
        const { filters } = parseAnalyticsQuery(req.nextUrl.searchParams, WaitingQuerySchema);
        return jsonResponse(await getTimeWaiting(ctx, filters));
    }),
);
