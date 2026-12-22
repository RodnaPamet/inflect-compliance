/**
 * What fills one person's week (Islestone module A21b; Islestone's route of the
 * same path, sub-phases 3.5b and 3.5c, same licensor; its owner decisions 283
 * and 299): `?userId&week`, `me` the caller, `unassigned` the work assigned to
 * nobody. `pm_workload.view`; the items only for who may read work items, and
 * the ways to rebalance a week over capacity only for a signed-in person who may
 * assign work items or change their dates. It changes nothing.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getWorkloadCell } from '@/app-layer/usecases/pm/workload';
import { WorkloadCellQuerySchema } from '@/app-layer/schemas/pm/workload.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_workload.view', async (req: NextRequest, _args, ctx) => {
        const query = WorkloadCellQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getWorkloadCell(ctx, query));
    }),
);
