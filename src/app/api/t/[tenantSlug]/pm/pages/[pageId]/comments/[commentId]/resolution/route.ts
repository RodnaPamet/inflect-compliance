/**
 * Resolve or reopen a page's conversation (PUT): anyone who may comment on
 * the page. (Islestone module A26b; Islestone's route of the same path,
 * sub-phase 4.1d, same licensor.) Under `pm_pages.comment`; the usecase asks
 * the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { resolvePageComment } from '@/app-layer/usecases/pm/page-comment';
import { ResolvePageCommentSchema } from '@/app-layer/schemas/pm/page.schemas';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; pageId: string; commentId: string };

export const PUT = withApiErrorHandling(
    requirePermission<Params>('pm_pages.comment', async (req: NextRequest, { params }, ctx) => {
        const { resolved } = await parseJsonBody(req, ResolvePageCommentSchema);
        return jsonResponse(await resolvePageComment(ctx, params.pageId, params.commentId, resolved));
    }),
);
