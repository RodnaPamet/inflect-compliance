/**
 * One PM cycle: read (GET), rename or move its dates (PATCH), delete an
 * upcoming one (DELETE, its items taken out first). (Islestone module A6a;
 * Islestone's route of the same path, same licensor.) Keys: `pm_cycles.view`
 * reads, `pm_cycles.manage` writes; the usecase asks the module gate and the
 * key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { deleteCycle, getCycle, updateCycle } from '@/app-layer/usecases/pm/cycle';
import { UpdateCycleSchema } from '@/app-layer/schemas/pm/cycle.schemas';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; cycleId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('pm_cycles.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCycle(ctx, params.cycleId));
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<Params>('pm_cycles.manage', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, UpdateCycleSchema);
        return jsonResponse(await updateCycle(ctx, params.cycleId, input));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<Params>('pm_cycles.manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await deleteCycle(ctx, params.cycleId));
    }),
);
