/**
 * Time totals over a window, grouped (Islestone module A20b; Islestone's route
 * of the same name, same licensor; its owner decisions 266, 273 and 274):
 * `?from=&to=[&projectId=&userId=&billable=]&groupBy=project|person|item|week`.
 * `pm_time.view`; the amounts are null without `pm_time.rates`. The usecase asks
 * the module gate and the keys again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getTimeTotals } from '@/app-layer/usecases/pm/time-totals';
import { TimeTotalsQuerySchema } from '@/app-layer/schemas/pm/billable-rate.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_time.view', async (req: NextRequest, _args, ctx) => {
        const { groupBy, ...filter } = TimeTotalsQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getTimeTotals(ctx, { filter, groupBy }));
    }),
);
