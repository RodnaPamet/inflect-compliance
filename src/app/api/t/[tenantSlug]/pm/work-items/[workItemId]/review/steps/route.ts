/**
 * Replace a work item's review steps not yet opened: every step of the
 * planned round, or those after the open one. `If-Match` names the round's
 * version and is required once the item has a live round (428). (Islestone
 * module A13a; Islestone's route of the same path, same licensor.)
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { setWorkItemReviewSteps } from '@/app-layer/usecases/pm/work-item-review';
import { SetWorkItemReviewStepsSchema } from '@/app-layer/schemas/pm/review.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SetWorkItemReviewStepsSchema);
        return jsonResponse(await setWorkItemReviewSteps(ctx, params.workItemId, input, expectedVersionFrom(req)));
    }),
);
