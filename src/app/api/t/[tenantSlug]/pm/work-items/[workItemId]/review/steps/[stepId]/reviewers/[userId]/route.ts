/**
 * Withdraw a reviewer who has not responded from a review step (Islestone
 * module A13a; Islestone's route of the same path, same licensor). On an open
 * step the usecase also asks for standing: the item's assignee, whoever sent
 * the round, or an admin of the module.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { removeReviewStepReviewer } from '@/app-layer/usecases/pm/work-item-review';

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string; stepId: string; userId: string }>('pm_work_items.edit', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await removeReviewStepReviewer(ctx, params.workItemId, params.stepId, params.userId));
    }),
);
