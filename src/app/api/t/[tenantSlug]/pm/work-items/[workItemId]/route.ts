/**
 * One work item: read (GET); edit its title, description, priority, type or
 * dates (PATCH, `If-Match` required for a title or description); delete it
 * with its sub-items (DELETE). (Islestone module A2; Islestone's route of the
 * same path, same licensor.) The route asks its key; the usecase asks the
 * module gate and the key again, and every read and write carries project
 * visibility.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { deleteWorkItem, getWorkItem, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { UpdateWorkItemSchema } from '@/app-layer/schemas/pm/work-item.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getWorkItem(ctx, params.workItemId));
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, UpdateWorkItemSchema);
        return jsonResponse(await updateWorkItem(ctx, params.workItemId, input, expectedVersionFrom(req)));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.delete', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await deleteWorkItem(ctx, params.workItemId));
    }),
);
