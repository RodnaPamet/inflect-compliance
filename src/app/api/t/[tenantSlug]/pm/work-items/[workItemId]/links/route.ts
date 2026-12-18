/**
 * A work item's links (GET); add a URL, pull request or commit (POST).
 * (Islestone module A2c; Islestone's route of the same path, same licensor.)
 * The route asks its key; the usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { addWorkItemLink, listWorkItemLinks } from '@/app-layer/usecases/pm/work-item-collab';
import { AddWorkItemLinkSchema } from '@/app-layer/schemas/pm/work-item.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await listWorkItemLinks(ctx, params.workItemId));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, AddWorkItemLinkSchema);
        return jsonResponse(await addWorkItemLink(ctx, params.workItemId, input), { status: 201 });
    }),
);
