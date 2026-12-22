/**
 * Restore a deleted PM goal and what was deleted with it.
 * (Islestone module A16; Islestone's `goals/[goalId]/restore` route, sub-phase 3.2, same
 * licensor.)
 *
 * Key: `pm_goals.manage`. The usecase asks the module gate and the keys
 * again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { restoreGoal } from '@/app-layer/usecases/pm/goal';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; goalId: string }>('pm_goals.manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await restoreGoal(ctx, params.goalId));
    }),
);
