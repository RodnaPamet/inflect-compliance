/**
 * Every active person with their capacity in force this week and the next change
 * (Islestone module A21a; Islestone's route of the same path, sub-phase 3.5a,
 * same licensor), for the settings page's table. `pm_workload.manage`; at most
 * 500 people (422 above). The usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listWorkloadMembers } from '@/app-layer/usecases/pm/workload-capacity';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_workload.manage', async (_req: NextRequest, _args, ctx) => jsonResponse(await listWorkloadMembers(ctx))),
);
