/**
 * Set a work item's estimate in its team's current unit, or clear it
 * (`{ "value": null }`) (PUT; `If-Match` optional, the version increases).
 * 409 `ESTIMATES_OFF` when the team does not estimate; 400 `ESTIMATE_UNIT`
 * when the body names another unit. (Islestone module A19a; Islestone's route
 * of the same path, same licensor; its owner decision 257.) The route asks
 * `pm_work_items.edit`; the usecase asks the module gate and the key again,
 * and every read and write carries project visibility.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { setWorkItemEstimate } from '@/app-layer/usecases/pm/work-item-estimate';
import { SetWorkItemEstimateSchema } from '@/app-layer/schemas/pm/work-item.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SetWorkItemEstimateSchema);
        return jsonResponse(await setWorkItemEstimate(ctx, params.workItemId, input, expectedVersionFrom(req)));
    }),
);
