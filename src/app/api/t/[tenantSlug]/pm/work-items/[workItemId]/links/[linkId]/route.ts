/**
 * Remove one of a work item's links; a link of another item is a 404.
 * (Islestone module A2c; Islestone's route of the same path, same licensor.)
 * The route asks its key; the usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { removeWorkItemLink } from '@/app-layer/usecases/pm/work-item-collab';

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string; linkId: string }>('pm_work_items.edit', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await removeWorkItemLink(ctx, params.workItemId, params.linkId));
    }),
);
