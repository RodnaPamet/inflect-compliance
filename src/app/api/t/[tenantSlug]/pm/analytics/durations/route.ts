/**
 * Cycle time and lead time of the items completed in a window, in working days
 * (`?from=&to=&measure=cycle|lead` and the list's filters), and with
 * `measure=cycle` the age of the items started now. Percentiles over every
 * completion; the newest 2,000 as points. The route asks `pm_analytics.view`; the
 * usecase asks the module gate and the key again, and project visibility
 * narrows every read. (Islestone module A22a; Islestone's route of the same
 * path, same licensor.)
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getDurations } from '@/app-layer/usecases/pm/analytics';
import { DurationsQuerySchema, parseAnalyticsQuery } from '@/app-layer/schemas/pm/analytics.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_analytics.view', async (req: NextRequest, _args, ctx) => {
        const { filters, own } = parseAnalyticsQuery(req.nextUrl.searchParams, DurationsQuerySchema);
        return jsonResponse(await getDurations(ctx, { ...filters, measure: own.measure }));
    }),
);
