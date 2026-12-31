/**
 * Name the active member a work item waits on, nobody (`{ "userId": null }`), or a firm in a
 * person's place (`{ "firmId": … }`, 8.4h) (PUT; `If-Match` optional, the version increases).
 * A closed item is refused (409 `ITEM_CLOSED`). (Islestone module A10a;
 * Islestone's route of the same path, same licensor; its owner decisions 103
 * to 105.) The route asks `pm_work_items.edit`; the usecase asks the module
 * gate and the key again, and every read and write carries project
 * visibility.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { setWorkItemWaitingOn } from '@/app-layer/usecases/pm/work-item';
import { SetWorkItemWaitingOnSchema } from '@/app-layer/schemas/pm/work-item.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SetWorkItemWaitingOnSchema);
        return jsonResponse(await setWorkItemWaitingOn(ctx, params.workItemId, input, expectedVersionFrom(req)));
    }),
);
