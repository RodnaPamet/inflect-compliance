/**
 * A page's comments with their recorded mentions (GET); add a comment or a
 * reply (POST). (Islestone module A26b; Islestone's route of the same path,
 * sub-phase 4.1d, same licensor.) Read under `pm_pages.view`, written under
 * `.comment`; the usecase asks the module gate, the key and the page's
 * visibility.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { addPageComment, listPageComments } from '@/app-layer/usecases/pm/page-comment';
import { CreatePageCommentSchema } from '@/app-layer/schemas/pm/page.schemas';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; pageId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('pm_pages.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await listPageComments(ctx, params.pageId));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<Params>('pm_pages.comment', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, CreatePageCommentSchema);
        return jsonResponse(await addPageComment(ctx, params.pageId, input), { status: 201 });
    }),
);
