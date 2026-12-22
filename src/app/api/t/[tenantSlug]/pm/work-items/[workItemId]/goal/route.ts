/**
 * Name a work item's own goal, or clear it (`{ "goalId": null }`) (PUT;
 * `If-Match` optional, the version increases). (Islestone module A16b;
 * Islestone's route of the same path, same licensor.) The route asks
 * `pm_work_items.edit`; the usecase asks the module gate and the key again,
 * and `pm_goals.view` when a goal is named.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { setWorkItemGoal } from '@/app-layer/usecases/pm/work-item-goal';
import { SetWorkItemGoalSchema } from '@/app-layer/schemas/pm/goal.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SetWorkItemGoalSchema);
        return jsonResponse(await setWorkItemGoal(ctx, params.workItemId, input, expectedVersionFrom(req)));
    }),
);
