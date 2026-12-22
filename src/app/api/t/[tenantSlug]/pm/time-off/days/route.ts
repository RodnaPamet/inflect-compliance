/**
 * Record or replace dates of time off (Islestone module A21a; Islestone's route
 * of the same path, same licensor; its owner decisions 286 to 288): one batch,
 * all or nothing, each replaced date naming the version read (409
 * `VERSION_CONFLICT` naming the dates). `pm_workload.time_off` for one's own;
 * another member's also asks `pm_workload.manage`, refused in the usecase with
 * an audited 403. A signed-in person only.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { setTimeOffDays } from '@/app-layer/usecases/pm/time-off';
import { SetTimeOffDaysSchema } from '@/app-layer/schemas/pm/workload.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_workload.time_off', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, SetTimeOffDaysSchema);
        return jsonResponse(await setTimeOffDays(ctx, input));
    }),
);
