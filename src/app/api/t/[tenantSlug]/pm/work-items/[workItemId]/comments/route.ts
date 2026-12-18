/**
 * A work item's live comments, newest first, one cursor page (GET); add one
 * (POST). (Islestone module A2c; Islestone's route of the same path, same
 * licensor.) The route asks its key; the usecase asks the module gate and the
 * key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { addComment, listComments } from '@/app-layer/usecases/pm/work-item-collab';
import { AddCommentSchema, PageQuerySchema } from '@/app-layer/schemas/pm/work-item.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.view', async (req: NextRequest, { params }, ctx) => {
        const page = PageQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listComments(ctx, params.workItemId, page));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.comment', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, AddCommentSchema);
        return jsonResponse(await addComment(ctx, params.workItemId, input), { status: 201 });
    }),
);
