/**
 * Skip a step of a work item's open review round: the item's assignee,
 * whoever sent the round, or an admin of the module, asked in the usecase.
 * `If-Match` names the round's version, optional. (Islestone module A13a;
 * Islestone's route of the same path, same licensor.)
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { skipReviewStep } from '@/app-layer/usecases/pm/work-item-review';
import { expectedVersionFrom } from '@/lib/pm/if-match';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string; stepId: string }>('pm_work_items.edit', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await skipReviewStep(ctx, params.workItemId, params.stepId, expectedVersionFrom(req)));
    }),
);
