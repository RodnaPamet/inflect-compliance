/**
 * Start an upload on a page: a tus creation, as an item's (Islestone module
 * A32a; Islestone's `pages/[pageId]/uploads` route, sub-phase 4.4c, same
 * licensor). The page is the path's; the metadata (`filename`, `target`) says
 * whether the file is the page's own or for the comment being written on it.
 * The key is `pm_pages.view`; the usecase asks the target's own (`.edit`, or
 * `.comment`). Cross-site requests are refused; the start budget is the items'
 * (60 an hour per member). A 404 while the deployment's `PM_FILES` is closed.
 */
import type { NextRequest } from 'next/server';

import { PageUploadMetadataSchema } from '@/app-layer/schemas/pm/file.schemas';
import { finishUpload } from '@/app-layer/usecases/pm/file-upload';
import { startPageUpload } from '@/app-layer/usecases/pm/page-attachment';
import { withApiErrorHandling } from '@/lib/errors/api';
import { badRequest } from '@/lib/errors/types';
import { refuseCrossSite, sessionUserId, whenPmFilesOpen } from '@/lib/pm/files/http';
import { handleTusCreation, parseTusCreation } from '@/lib/pm/files/tus';
import { requirePermission } from '@/lib/security/permission-middleware';
import { PM_UPLOAD_START_LIMIT } from '@/lib/security/rate-limit';

export const POST = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<{ tenantSlug: string; pageId: string }>('pm_pages.view', async (req: NextRequest, { params }, ctx) => {
            refuseCrossSite(req);
            const creation = parseTusCreation(req.headers);
            if (!creation) throw badRequest('An upload needs its length and its file name.', { reason: 'UPLOAD_HEADERS_INVALID' });
            const meta = PageUploadMetadataSchema.safeParse(creation.metadata);
            if (!meta.success) throw badRequest('An upload needs its file name and what it is attached to.', { reason: 'UPLOAD_HEADERS_INVALID' });
            const { filename, target } = meta.data;
            const { pageId } = params;
            const upload = await startPageUpload(ctx, { pageId, target, fileName: filename, byteCount: creation.byteCount });
            return handleTusCreation(req, upload.id, () => finishUpload(ctx, upload.id, { pageId }));
        }),
    ),
    { rateLimit: { config: PM_UPLOAD_START_LIMIT, scope: 'pm-upload-start', getUserId: sessionUserId } },
);
