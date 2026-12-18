/**
 * Edit a comment, its author only (PATCH); delete it, its author or one who
 * administers projects (DELETE). (Islestone module A2c; Islestone's route of
 * the same path, same licensor.) The route asks its key; the usecase asks the
 * module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { deleteComment, editComment } from '@/app-layer/usecases/pm/work-item-collab';
import { EditCommentSchema } from '@/app-layer/schemas/pm/work-item.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string; commentId: string }>('pm_work_items.comment', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, EditCommentSchema);
        return jsonResponse(await editComment(ctx, params.workItemId, params.commentId, input));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string; commentId: string }>('pm_work_items.comment', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await deleteComment(ctx, params.workItemId, params.commentId));
    }),
);
