/**
 * One person's time off in a window of dates (Islestone module A21a; Islestone's
 * route of the same path, sub-phase 3.5a, same licensor; its owner decisions
 * 287 and 303): `?from&to[&userId]`, at most 366 days, one's own by default.
 * `pm_workload.view`. The type is on each date only for the person themselves
 * and holders of `pm_workload.manage`; the key is absent for everybody else.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listTimeOff } from '@/app-layer/usecases/pm/time-off';
import { TimeOffQuerySchema } from '@/app-layer/schemas/pm/workload.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_workload.view', async (req: NextRequest, _args, ctx) => {
        const query = TimeOffQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listTimeOff(ctx, query));
    }),
);
