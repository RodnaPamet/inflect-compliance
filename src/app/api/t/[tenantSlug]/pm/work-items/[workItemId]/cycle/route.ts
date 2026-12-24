/**
 * Put a work item in a cycle of its own team, or take it out
 * (`{ "cycleId": null }`) (PUT; `If-Match` optional, the version increases).
 * (Islestone module A6a; Islestone's route of the same path, same licensor.)
 * The route asks `pm_work_items.edit`; the usecase asks the module gate and
 * the key again, and every read and write carries project visibility.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { setWorkItemCycle } from '@/app-layer/usecases/pm/cycle';
import { SetWorkItemCycleSchema } from '@/app-layer/schemas/pm/cycle.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SetWorkItemCycleSchema);
        return jsonResponse(await setWorkItemCycle(ctx, params.workItemId, input, expectedVersionFrom(req)));
    }),
);
