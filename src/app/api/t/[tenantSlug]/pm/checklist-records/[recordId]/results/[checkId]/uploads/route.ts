/**
 * Start an upload of a check result's evidence: a tus creation, as an item's
 * (Islestone module A32d; the evidence arm of Islestone's `uploads` route,
 * sub-phase 4.5b, same licensor; its owner decision 539). The record and the check
 * are the path's; the metadata holds the file's name alone. POST,
 * `pm_checklists.record`, a person. Cross-site requests are refused; the start
 * budget is the items' (60 an hour per member). A 404 while the deployment's
 * `PM_FILES` is closed.
 */
import type { NextRequest } from 'next/server';

import { EvidenceUploadMetadataSchema } from '@/app-layer/schemas/pm/file.schemas';
import { evidenceUploadsOf, startEvidenceUpload } from '@/app-layer/usecases/pm/checklist-evidence';
import { finishUpload } from '@/app-layer/usecases/pm/file-upload';
import { withApiErrorHandling } from '@/lib/errors/api';
import { badRequest } from '@/lib/errors/types';
import { refuseCrossSite, sessionUserId, whenPmFilesOpen } from '@/lib/pm/files/http';
import { handleTusCreation, parseTusCreation } from '@/lib/pm/files/tus';
import { requirePermission } from '@/lib/security/permission-middleware';
import { PM_UPLOAD_START_LIMIT } from '@/lib/security/rate-limit';

export const POST = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<{ tenantSlug: string; recordId: string; checkId: string }>('pm_checklists.record', async (req: NextRequest, { params }, ctx) => {
            const { recordId, checkId } = params;
            refuseCrossSite(req);
            const creation = parseTusCreation(req.headers);
            if (!creation) throw badRequest('An upload needs its length and its file name.', { reason: 'UPLOAD_HEADERS_INVALID' });
            const meta = EvidenceUploadMetadataSchema.safeParse(creation.metadata);
            if (!meta.success) throw badRequest('An upload needs its length and its file name.', { reason: 'UPLOAD_HEADERS_INVALID' });
            const upload = await startEvidenceUpload(ctx, { recordId, checkId, fileName: meta.data.filename, byteCount: creation.byteCount });
            return handleTusCreation(req, upload.id, async () => finishUpload(ctx, upload.id, await evidenceUploadsOf(ctx, recordId, checkId)));
        }),
    ),
    { rateLimit: { config: PM_UPLOAD_START_LIMIT, scope: 'pm-upload-start', getUserId: sessionUserId } },
);
