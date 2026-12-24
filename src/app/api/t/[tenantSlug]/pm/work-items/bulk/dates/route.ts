/**
 * Change the dates of a work item and of the items it pushes later, at most
 * 100 in all: all or nothing, each item's version checked against its locked
 * row. (Islestone module A15; Islestone's route of the same path, same
 * licensor.) The route asks its key; the usecase asks the module gate and the
 * key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { rescheduleWorkItems } from '@/app-layer/usecases/pm/work-item-reschedule';
import { RescheduleWorkItemsSchema } from '@/app-layer/schemas/pm/work-item.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_work_items.edit', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, RescheduleWorkItemsSchema);
        return jsonResponse(await rescheduleWorkItems(ctx, input));
    }),
);
