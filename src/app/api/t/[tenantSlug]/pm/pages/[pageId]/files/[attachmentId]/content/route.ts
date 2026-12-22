/**
 * The local store's download of a page's file (Islestone module A32a;
 * Islestone's route of the same path, sub-phase 4.4c, same licensor). GET,
 * `pm_pages.view`, with the token the download redirect wrote: this person's,
 * for this file, five minutes old at most. A 404 while the deployment's
 * `PM_FILES` is closed.
 */
import type { NextRequest } from 'next/server';

import { FileContentQuerySchema } from '@/app-layer/schemas/pm/file.schemas';
import { readAttachmentContent } from '@/app-layer/usecases/pm/attachment';
import { filesOfPage } from '@/app-layer/usecases/pm/page-attachment';
import { withApiErrorHandling } from '@/lib/errors/api';
import { fileResponse, whenPmFilesOpen } from '@/lib/pm/files/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<{ tenantSlug: string; pageId: string; attachmentId: string }>('pm_pages.view', async (req: NextRequest, { params }, ctx) => {
            const { token } = FileContentQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
            return fileResponse(await readAttachmentContent(ctx, params.attachmentId, token, filesOfPage(params.pageId)));
        }),
    ),
);
