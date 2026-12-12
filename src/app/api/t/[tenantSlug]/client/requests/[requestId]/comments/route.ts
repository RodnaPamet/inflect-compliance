/**
 * GET / POST /api/t/[tenantSlug]/client/requests/[requestId]/comments — the
 * request's discussion with the auditors, for a Client who sees it; posting is
 * for the people it is asked of (Infleqt Audit 3b).
 */
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { getClientCtx } from '@/app-layer/context';
import { addClientRequestComment, listClientRequestComments } from '@/app-layer/usecases/comments';
import { COMMENT_MAX_LENGTH } from '@/lib/comments/comment-rules';
import { parseJsonBody } from '@/lib/validation/route';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; requestId: string };

const CommentSchema = z.object({
    body: z.string().min(1).max(COMMENT_MAX_LENGTH * 2),
    parentId: z.string().max(64).optional().nullable(),
}).strict();

export const GET = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const p = await params;
    const ctx = await getClientCtx(p, req);
    return jsonResponse(await listClientRequestComments(ctx, p.requestId));
});

export const POST = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const p = await params;
    const ctx = await getClientCtx(p, req);
    const body = await parseJsonBody(req, CommentSchema);
    return jsonResponse(await addClientRequestComment(ctx, p.requestId, body), { status: 201 });
});
