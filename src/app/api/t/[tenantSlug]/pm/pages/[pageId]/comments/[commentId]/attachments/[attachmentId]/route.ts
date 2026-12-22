/**
 * Remove one of a page comment's files, its author only (Islestone module
 * A32a; Islestone's route of the same path, sub-phase 4.4c, same licensor).
 * DELETE, `pm_pages.comment`; the usecase asks who wrote the comment. A 404
 * while the deployment's `PM_FILES` is closed.
 */
import type { NextRequest } from 'next/server';

import { removePageCommentAttachment } from '@/app-layer/usecases/pm/page-attachment';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenPmFilesOpen } from '@/lib/pm/files/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const DELETE = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<{ tenantSlug: string; pageId: string; commentId: string; attachmentId: string }>('pm_pages.comment', async (_req: NextRequest, { params }, ctx) =>
            jsonResponse(await removePageCommentAttachment(ctx, params.pageId, params.commentId, params.attachmentId)),
        ),
    ),
);
