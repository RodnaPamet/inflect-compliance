/**
 * Sign off or return a work item at its open review step (Islestone module
 * A13a; Islestone's route of the same path, same licensor). The route asks
 * `pm_work_items.view`, since a reviewer need not be able to edit; the usecase
 * admits only the signed-in person named on the step, never the item's
 * assignee, and writes `AUTHZ_DENIED` for anyone else.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { respondToReviewStep } from '@/app-layer/usecases/pm/work-item-review';
import { RespondToWorkItemReviewSchema } from '@/app-layer/schemas/pm/review.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string; stepId: string }>('pm_work_items.view', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, RespondToWorkItemReviewSchema);
        return jsonResponse(await respondToReviewStep(ctx, params.workItemId, params.stepId, input));
    }),
);
