/**
 * A work item's labels: add some (POST), or replace them as a whole (PUT, `If-
 * Match` optional). (Islestone module A2b; Islestone's route of the same path,
 * same licensor.) The route asks its key; the usecase asks the module gate and
 * the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { addWorkItemLabels, setWorkItemLabels } from '@/app-layer/usecases/pm/work-item-labels';
import { AddWorkItemLabelsSchema, SetWorkItemLabelsSchema } from '@/app-layer/schemas/pm/work-item.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, AddWorkItemLabelsSchema);
        return jsonResponse(await addWorkItemLabels(ctx, params.workItemId, input.labelIds));
    }),
);

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SetWorkItemLabelsSchema);
        return jsonResponse(await setWorkItemLabels(ctx, params.workItemId, input.labelIds, expectedVersionFrom(req)));
    }),
);
