/**
 * Read one of a page's files, its comments' included (Islestone module A32a;
 * Islestone's `pages/[pageId]/files/[attachmentId]` route, sub-phase 4.4c, same
 * licensor; its owner decision 537). GET, `pm_pages.view`; `?as=` and every
 * answer are the item's file route's. A file of another page, or of an item, is
 * a 404 here. A 404 while the deployment's `PM_FILES` is closed.
 */
import type { NextRequest } from 'next/server';

import { FileReadQuerySchema } from '@/app-layer/schemas/pm/file.schemas';
import { readAttachmentFile } from '@/app-layer/usecases/pm/attachment';
import { filesOfPage } from '@/app-layer/usecases/pm/page-attachment';
import { withApiErrorHandling } from '@/lib/errors/api';
import { fileReadResponse, whenPmFilesOpen } from '@/lib/pm/files/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<{ tenantSlug: string; pageId: string; attachmentId: string }>('pm_pages.view', async (req: NextRequest, { params }, ctx) => {
            const { as } = FileReadQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
            const read = await readAttachmentFile(ctx, params.attachmentId, as, filesOfPage(params.pageId));
            return fileReadResponse(read, `/api/t/${encodeURIComponent(params.tenantSlug)}/pm/pages/${encodeURIComponent(params.pageId)}/files/${encodeURIComponent(params.attachmentId)}/content`);
        }),
    ),
);
