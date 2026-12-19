/**
 * Work items: the visible live list, one cursor page under the list's filters
 * (GET); create (POST). (Islestone module A2; Islestone's route of the same
 * path, same licensor.) The route asks its key; the usecase asks the module
 * gate and the key again, and every read and write carries project visibility.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { createWorkItem, listWorkItems } from '@/app-layer/usecases/pm/work-item';
import { CreateWorkItemSchema, splitListQuery, WorkItemQuerySchema } from '@/app-layer/schemas/pm/work-item.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_work_items.view', async (req: NextRequest, _args, ctx) => {
        const { rest, customFields } = splitListQuery(req.nextUrl.searchParams);
        const query = WorkItemQuerySchema.parse(rest);
        return jsonResponse(await listWorkItems(ctx, { ...query, customFields }));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_work_items.create', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, CreateWorkItemSchema);
        return jsonResponse(await createWorkItem(ctx, input), { status: 201 });
    }),
);
