/**
 * Why a work item exists, in one statement (GET): its parents, project,
 * initiative and goals, and its own goal's chain. (Islestone module A16b;
 * Islestone's route of the same path, same licensor.) The route asks
 * `pm_work_items.view`; the usecase asks the module gate and the key again,
 * and counts the goals a reader without `pm_goals.view` may not see.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getWorkItemAncestry } from '@/app-layer/usecases/pm/work-item-ancestry';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getWorkItemAncestry(ctx, params.workItemId));
    }),
);
