/**
 * Remove dates of time off for good (Islestone module A21a; Islestone's route of
 * the same path, same licensor; its owner decision 288): one batch, all or
 * nothing, each date naming the version read. Who may is as for recording them.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { removeTimeOffDays } from '@/app-layer/usecases/pm/time-off';
import { RemoveTimeOffDaysSchema } from '@/app-layer/schemas/pm/workload.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_workload.time_off', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, RemoveTimeOffDaysSchema);
        return jsonResponse(await removeTimeOffDays(ctx, input));
    }),
);
