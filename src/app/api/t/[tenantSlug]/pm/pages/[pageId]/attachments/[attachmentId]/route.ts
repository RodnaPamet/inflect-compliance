/**
 * Remove one of a page's own files (Islestone module A32a; Islestone's route of
 * the same path, sub-phase 4.4c, same licensor). DELETE, `pm_pages.edit`; the
 * purge deletes the file 30 days later. A 404 while the deployment's `PM_FILES`
 * is closed.
 */
import type { NextRequest } from 'next/server';

import { removePageAttachment } from '@/app-layer/usecases/pm/page-attachment';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenPmFilesOpen } from '@/lib/pm/files/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const DELETE = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<{ tenantSlug: string; pageId: string; attachmentId: string }>('pm_pages.edit', async (_req: NextRequest, { params }, ctx) =>
            jsonResponse(await removePageAttachment(ctx, params.pageId, params.attachmentId)),
        ),
    ),
);
