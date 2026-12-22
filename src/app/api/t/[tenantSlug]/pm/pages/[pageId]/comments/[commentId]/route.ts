/**
 * One page comment: change its text, its author only (PATCH); delete it, its
 * author or one who administers the module, a root with its replies (DELETE).
 * (Islestone module A26b; Islestone's route of the same path, sub-phase 4.1d,
 * same licensor.) Under `pm_pages.comment`; the usecase asks the module gate
 * and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { deletePageComment, editPageComment } from '@/app-layer/usecases/pm/page-comment';
import { EditPageCommentSchema } from '@/app-layer/schemas/pm/page.schemas';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; pageId: string; commentId: string };

export const PATCH = withApiErrorHandling(
    requirePermission<Params>('pm_pages.comment', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, EditPageCommentSchema);
        return jsonResponse(await editPageComment(ctx, params.pageId, params.commentId, input));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<Params>('pm_pages.comment', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await deletePageComment(ctx, params.pageId, params.commentId));
    }),
);
