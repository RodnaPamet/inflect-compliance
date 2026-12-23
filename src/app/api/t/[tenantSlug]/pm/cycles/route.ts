/**
 * The PM module's cycles: list them (GET; `?teamId=`, `?status=`) and make a
 * one-off cycle (POST). (Islestone module A6a; Islestone's route of the same
 * path, same licensor.) Keys: `pm_cycles.view` reads, `pm_cycles.manage`
 * writes; the usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { createCycle, listCycles } from '@/app-layer/usecases/pm/cycle';
import { CreateCycleSchema, CycleQuerySchema } from '@/app-layer/schemas/pm/cycle.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_cycles.view', async (req: NextRequest, _args, ctx) => {
        const query = CycleQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listCycles(ctx, query));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_cycles.manage', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, CreateCycleSchema);
        return jsonResponse(await createCycle(ctx, input), { status: 201 });
    }),
);
