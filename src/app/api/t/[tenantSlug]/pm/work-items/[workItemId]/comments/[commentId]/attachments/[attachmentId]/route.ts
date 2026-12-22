/**
 * Remove one of a comment's files, its author only (Islestone module A31b;
 * Islestone's route of the same path, sub-phase 4.4b, same licensor). DELETE,
 * `pm_work_items.comment`; the usecase asks who wrote the comment. A 404 while
 * the deployment's `PM_FILES` is closed.
 */
import type { NextRequest } from 'next/server';

import { removeCommentAttachment } from '@/app-layer/usecases/pm/attachment';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenPmFilesOpen } from '@/lib/pm/files/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const DELETE = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<{ tenantSlug: string; workItemId: string; commentId: string; attachmentId: string }>('pm_work_items.comment', async (_req: NextRequest, { params }, ctx) =>
            jsonResponse(await removeCommentAttachment(ctx, params.workItemId, params.commentId, params.attachmentId)),
        ),
    ),
);
