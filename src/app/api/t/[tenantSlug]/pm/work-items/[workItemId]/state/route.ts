/**
 * Move a work item to another state of its team (`If-Match` optional).
 * (Islestone module A2; Islestone's route of the same path, same licensor.)
 * The route asks its key; the usecase asks the module gate and the key again,
 * and every read and write carries project visibility.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { setWorkItemState } from '@/app-layer/usecases/pm/work-item';
import { SetWorkItemStateSchema } from '@/app-layer/schemas/pm/work-item.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SetWorkItemStateSchema);
        return jsonResponse(await setWorkItemState(ctx, params.workItemId, input, expectedVersionFrom(req)));
    }),
);
