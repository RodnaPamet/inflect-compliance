/**
 * A work item's repeat (Islestone module A7d; Islestone's route of the same
 * path, sub-phase 2.5d, same licensor): its place in a series (GET), set,
 * change, hold or resume it (PUT), or stop it (DELETE). A repeat row carries
 * no version, so no `If-Match`. The route asks its key (setting one takes
 * `pm_work_items.create`, the job making each copy as the caller); the
 * usecase asks the module gate and the keys again (setting asks
 * `pm_work_items.edit` too).
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getWorkItemSeries, removeWorkItemRecurrence, setWorkItemRecurrence } from '@/app-layer/usecases/pm/recurrence';
import { SetRecurrenceSchema } from '@/app-layer/schemas/pm/recurrence.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getWorkItemSeries(ctx, params.workItemId));
    }),
);

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.create', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SetRecurrenceSchema);
        return jsonResponse(await setWorkItemRecurrence(ctx, params.workItemId, input));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.edit', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await removeWorkItemRecurrence(ctx, params.workItemId));
    }),
);
