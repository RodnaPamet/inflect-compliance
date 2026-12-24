/**
 * The workspace's default capacity (Islestone module A21a; Islestone's route of
 * the same name, sub-phase 3.5a, same licensor; its owner decision 284): the
 * hours a week of a member with none of their own. GET asks `pm_workload.view`;
 * PUT `pm_workload.manage` as a person (`If-Match` optional), audited
 * `WORKLOAD_SETTINGS_SET`. The usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getWorkloadSettings, setWorkloadSettings } from '@/app-layer/usecases/pm/workload-capacity';
import { WorkloadSettingsSchema } from '@/app-layer/schemas/pm/workload.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_workload.view', async (_req: NextRequest, _args, ctx) => jsonResponse(await getWorkloadSettings(ctx))),
);

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_workload.manage', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, WorkloadSettingsSchema);
        return jsonResponse(await setWorkloadSettings(ctx, input, expectedVersionFrom(req)));
    }),
);
