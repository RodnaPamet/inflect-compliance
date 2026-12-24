/**
 * The local store's download (Islestone module A31b; Islestone's
 * `files/[attachmentId]/content` route, sub-phase 4.4b, same licensor; its
 * owner decision 463). GET, `pm_work_items.view`, with the token the download
 * redirect wrote: this person's, for this file, five minutes old at most. With
 * an S3 store the redirect names the store itself and this route is not used.
 * A 404 while the deployment's `PM_FILES` is closed.
 */
import type { NextRequest } from 'next/server';

import { FileContentQuerySchema } from '@/app-layer/schemas/pm/file.schemas';
import { readAttachmentContent } from '@/app-layer/usecases/pm/attachment';
import { withApiErrorHandling } from '@/lib/errors/api';
import { fileResponse, whenPmFilesOpen } from '@/lib/pm/files/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<{ tenantSlug: string; attachmentId: string }>('pm_work_items.view', async (req: NextRequest, { params }, ctx) => {
            const { token } = FileContentQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
            return fileResponse(await readAttachmentContent(ctx, params.attachmentId, token));
        }),
    ),
);
