/**
 * Take one label off a work item. (Islestone module A2b; Islestone's route of
 * the same path, same licensor.) The route asks its key; the usecase asks the
 * module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { removeWorkItemLabel } from '@/app-layer/usecases/pm/work-item-labels';

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string; labelId: string }>('pm_work_items.edit', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await removeWorkItemLabel(ctx, params.workItemId, params.labelId));
    }),
);
