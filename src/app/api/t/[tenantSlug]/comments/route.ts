import { NextRequest } from 'next/server';
import { addComment, listComments } from '@/app-layer/usecases/comments';
import { parseJsonBody } from '@/lib/validation/route';
import { AddCommentSchema, CommentListQuerySchema } from '@/lib/schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/**
 * Comments on a control, evidence, a finding or an audit checklist item
 * (#6037).
 *
 * GET reads an item's threads. The route admits a holder of any of the four
 * items' view keys; the use case then asks the one the named item needs.
 * POST posts a comment or a reply, under `comments.create` plus that view key.
 * Neither grants editing the item.
 */
export const GET = withApiErrorHandling(
    requirePermission(
        { keys: ['controls.view', 'evidence.view', 'findings.view', 'audits.view'], mode: 'any' },
        async (req: NextRequest, _routeArgs, ctx) => {
            const query = CommentListQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
            return jsonResponse(await listComments(ctx, { type: query.targetType, id: query.targetId }));
        },
    ),
);

export const POST = withApiErrorHandling(
    requirePermission('comments.create', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, AddCommentSchema);
        return jsonResponse(await addComment(ctx, body), { status: 201 });
    }),
);
