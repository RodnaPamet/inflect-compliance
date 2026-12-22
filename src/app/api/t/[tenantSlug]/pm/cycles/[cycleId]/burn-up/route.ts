/**
 * A PM cycle's burn-up (GET): one point a day from its start to the earlier
 * of its end and today, computed from the transition record over the items
 * the caller can see. (Islestone module A6b; Islestone's route of the same
 * path, same licensor.) `?measure=points|hours` (A19a) sums the estimates
 * the record holds instead of counting items, while the cycle's team
 * estimates in that unit (400 `MEASURE_UNAVAILABLE` otherwise). The route asks
 * `pm_cycles.view`; the usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getCycleBurnUp } from '@/app-layer/usecases/pm/cycle';
import { BurnUpQuerySchema } from '@/app-layer/schemas/pm/cycle.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; cycleId: string }>('pm_cycles.view', async (req: NextRequest, { params }, ctx) => {
        const { measure } = BurnUpQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getCycleBurnUp(ctx, params.cycleId, new Date(), measure));
    }),
);
