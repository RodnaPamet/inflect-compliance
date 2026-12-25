/**
 * One evidence upload's chunks, resume probe and stop (Islestone module A32d; the
 * evidence arm of Islestone's route, sub-phase 4.5b, same licensor; tus `PATCH`,
 * `HEAD` and `DELETE`), under `pm_checklists.record`: each first finds the upload
 * the caller's own, live and started for this check's result; any other is the
 * same 404. Chunks share the items' budget (600 a minute per member). A 404 while
 * the deployment's `PM_FILES` is closed.
 */
import type { NextRequest } from 'next/server';

import { evidenceUploadsOf } from '@/app-layer/usecases/pm/checklist-evidence';
import { assertOwnUpload, cancelUpload, finishUpload } from '@/app-layer/usecases/pm/file-upload';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { refuseCrossSite, sessionUserId, whenPmFilesOpen } from '@/lib/pm/files/http';
import { handleTusRequest } from '@/lib/pm/files/tus';
import { requirePermission } from '@/lib/security/permission-middleware';
import { PM_UPLOAD_CHUNK_LIMIT } from '@/lib/security/rate-limit';

type Params = { tenantSlug: string; recordId: string; checkId: string; uploadId: string };

export const PATCH = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<Params>('pm_checklists.record', async (req: NextRequest, { params }, ctx) => {
            const { recordId, checkId, uploadId } = params;
            refuseCrossSite(req);
            const uploads = await evidenceUploadsOf(ctx, recordId, checkId);
            await assertOwnUpload(ctx, uploadId, uploads);
            return handleTusRequest(req, () => finishUpload(ctx, uploadId, uploads));
        }),
    ),
    { rateLimit: { config: PM_UPLOAD_CHUNK_LIMIT, scope: 'pm-upload-chunk', getUserId: sessionUserId } },
);

export const DELETE = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<Params>('pm_checklists.record', async (req: NextRequest, { params }, ctx) => {
            const { recordId, checkId, uploadId } = params;
            refuseCrossSite(req);
            const outcome = await cancelUpload(ctx, uploadId, await evidenceUploadsOf(ctx, recordId, checkId));
            if (!outcome.cancelled) return jsonResponse(outcome);
            return new Response(null, { status: 204, headers: { 'Tus-Resumable': '1.0.0' } });
        }),
    ),
);

export const HEAD = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<Params>('pm_checklists.record', async (req: NextRequest, { params }, ctx) => {
            const { recordId, checkId, uploadId } = params;
            await assertOwnUpload(ctx, uploadId, await evidenceUploadsOf(ctx, recordId, checkId));
            return handleTusRequest(req, async () => {});
        }),
    ),
);
