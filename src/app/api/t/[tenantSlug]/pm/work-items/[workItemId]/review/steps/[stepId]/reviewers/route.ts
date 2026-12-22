/**
 * Add one reviewer to a review step that has not ended (Islestone module
 * A13a; Islestone's route of the same path, same licensor).
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { addReviewStepReviewer } from '@/app-layer/usecases/pm/work-item-review';
import { AddWorkItemReviewerSchema } from '@/app-layer/schemas/pm/review.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string; stepId: string }>('pm_work_items.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, AddWorkItemReviewerSchema);
        return jsonResponse(await addReviewStepReviewer(ctx, params.workItemId, params.stepId, input));
    }),
);
