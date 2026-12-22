/**
 * One PM goal: its page (GET), change it (PATCH; a title or description change
 * names the version in `If-Match`), delete it with the goals and initiatives
 * below it (DELETE).
 * (Islestone module A16; Islestone's `goals/[goalId]` route, sub-phase 3.2, same
 * licensor.)
 *
 * Keys: read under `pm_goals.view`, changed under `pm_goals.manage`. The usecase asks the module gate and the keys
 * again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { deleteGoal, getGoal, updateGoal } from '@/app-layer/usecases/pm/goal';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { UpdateGoalSchema } from '@/app-layer/schemas/pm/goal.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; goalId: string }>('pm_goals.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getGoal(ctx, params.goalId));
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; goalId: string }>('pm_goals.manage', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, UpdateGoalSchema);
        return jsonResponse(await updateGoal(ctx, params.goalId, input, expectedVersionFrom(req)));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; goalId: string }>('pm_goals.manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await deleteGoal(ctx, params.goalId));
    }),
);
