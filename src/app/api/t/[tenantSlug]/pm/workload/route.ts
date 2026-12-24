/**
 * Everyone's capacity and counted work by week (Islestone module A21b;
 * Islestone's route of the same name, sub-phase 3.5b, same licensor; its owner
 * decisions 284 to 297): `?from&weeks&userId&projectId&teamId&recipientListId&over`,
 * at most 26 weeks from the current one, 500 people and 20,000 items (422
 * above). `pm_workload.view`; dates and hours of time off only, never a type.
 * The usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getWorkload } from '@/app-layer/usecases/pm/workload';
import { WorkloadQuerySchema } from '@/app-layer/schemas/pm/workload.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_workload.view', async (req: NextRequest, _args, ctx) => {
        const query = WorkloadQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getWorkload(ctx, query));
    }),
);
