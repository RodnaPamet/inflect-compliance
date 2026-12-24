/**
 * Start an upload: a tus creation (Islestone module A31a; Islestone's `uploads`
 * route, sub-phase 4.4b, same licensor; its owner decision 453). The route
 * reads the length and the metadata (`filename`, `parent`, `workItemId`)
 * itself, reserves the bytes and writes the `FileUpload` row through
 * `startUpload`, then hands the request to tus under that row's id. The key is
 * `pm_work_items.view`; the usecase asks the parent's own write key
 * (`pm_work_items.edit` for an item, `pm_work_items.comment` for a comment's
 * file). Cross-site requests are refused; 60 starts an hour per member. A 404
 * while the deployment's `PM_FILES` is closed.
 */
import type { NextRequest } from 'next/server';

import { UploadMetadataSchema } from '@/app-layer/schemas/pm/file.schemas';
import { finishUpload, startUpload } from '@/app-layer/usecases/pm/file-upload';
import { withApiErrorHandling } from '@/lib/errors/api';
import { badRequest } from '@/lib/errors/types';
import { refuseCrossSite, sessionUserId, whenPmFilesOpen } from '@/lib/pm/files/http';
import { handleTusCreation, parseTusCreation } from '@/lib/pm/files/tus';
import { requirePermission } from '@/lib/security/permission-middleware';
import { PM_UPLOAD_START_LIMIT } from '@/lib/security/rate-limit';

export const POST = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<{ tenantSlug: string }>('pm_work_items.view', async (req: NextRequest, _args, ctx) => {
            refuseCrossSite(req);
            const creation = parseTusCreation(req.headers);
            if (!creation) throw badRequest('An upload needs its length and its file name.', { reason: 'UPLOAD_HEADERS_INVALID' });
            const meta = UploadMetadataSchema.safeParse(creation.metadata);
            if (!meta.success) throw badRequest('An upload needs its file name and what it is attached to.', { reason: 'UPLOAD_HEADERS_INVALID' });
            const { filename, parent, workItemId } = meta.data;
            const upload = await startUpload(ctx, { parent, workItemId, fileName: filename, byteCount: creation.byteCount });
            return handleTusCreation(req, upload.id, () => finishUpload(ctx, upload.id));
        }),
    ),
    { rateLimit: { config: PM_UPLOAD_START_LIMIT, scope: 'pm-upload-start', getUserId: sessionUserId } },
);
