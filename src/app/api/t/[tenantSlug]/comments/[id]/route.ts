import { NextRequest } from 'next/server';
import { editComment, removeComment } from '@/app-layer/usecases/comments';
import { parseJsonBody } from '@/lib/validation/route';
import { EditCommentSchema } from '@/lib/schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/**
 * One comment (#6037). PATCH: the author edits their own. DELETE: the author
 * removes their own, or a holder of `comments.moderate` removes anybody's; the
 * row stays with its text gone, so a thread keeps its replies.
 */
export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; id: string }>('comments.create', async (req: NextRequest, { params }, ctx) => {
        const { id } = await params;
        const body = await parseJsonBody(req, EditCommentSchema);
        return jsonResponse(await editComment(ctx, id, body));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; id: string }>(
        { keys: ['comments.create', 'comments.moderate'], mode: 'any' },
        async (_req: NextRequest, { params }, ctx) => {
            const { id } = await params;
            return jsonResponse(await removeComment(ctx, id));
        },
    ),
);
