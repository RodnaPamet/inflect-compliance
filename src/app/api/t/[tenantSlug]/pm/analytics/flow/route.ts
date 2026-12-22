/**
 * Cumulative flow over a window and, with `burnUp=1`, the burn-up of any scope
 * (`?from=&to=&burnUp=0|1&measure=items|points|hours` and the list's filters):
 * at most 20,000 items followed (422 `ANALYTICS_TOO_LARGE`); 400
 * `MEASURE_UNAVAILABLE` when a team in scope does not estimate in the unit. The route asks `pm_analytics.view`; the
 * usecase asks the module gate and the key again, and project visibility
 * narrows every read. (Islestone module A22a; Islestone's route of the same
 * path, same licensor.)
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getFlow } from '@/app-layer/usecases/pm/analytics';
import { FlowQuerySchema, parseAnalyticsQuery } from '@/app-layer/schemas/pm/analytics.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_analytics.view', async (req: NextRequest, _args, ctx) => {
        const { filters, own } = parseAnalyticsQuery(req.nextUrl.searchParams, FlowQuerySchema);
        return jsonResponse(await getFlow(ctx, { ...filters, burnUp: own.burnUp === '1', measure: own.measure }));
    }),
);
