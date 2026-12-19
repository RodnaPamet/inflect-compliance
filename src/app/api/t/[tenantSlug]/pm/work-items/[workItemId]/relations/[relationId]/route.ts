/**
 * Remove one of a work item's relations; a relation of another item is a 404.
 * (Islestone module A2b; Islestone's route of the same path, same licensor.)
 * The route asks its key; the usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { removeWorkItemRelation } from '@/app-layer/usecases/pm/work-item-relations';

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string; relationId: string }>('pm_work_items.edit', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await removeWorkItemRelation(ctx, params.workItemId, params.relationId));
    }),
);
