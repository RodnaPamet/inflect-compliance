/**
 * A PM team's cycle schedule: read it (GET; the defaults when never saved)
 * and save it (PUT; while enabled, its empty upcoming cycles are replaced and
 * its windows filled). (Islestone module A6a; Islestone's route of the same
 * path, same licensor.) Keys: `pm_cycles.view` reads, `pm_cycles.manage`
 * saves; the usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getCycleSchedule, setCycleSchedule } from '@/app-layer/usecases/pm/cycle';
import { SetCycleScheduleSchema } from '@/app-layer/schemas/pm/cycle.schemas';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; teamId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('pm_cycles.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCycleSchedule(ctx, params.teamId));
    }),
);

export const PUT = withApiErrorHandling(
    requirePermission<Params>('pm_cycles.manage', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SetCycleScheduleSchema);
        return jsonResponse(await setCycleSchedule(ctx, params.teamId, input));
    }),
);
