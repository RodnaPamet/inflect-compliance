/**
 * One upload's chunks, resume probe and stop (Islestone module A31a;
 * Islestone's `uploads/[uploadId]` route, sub-phase 4.4b, same licensor; tus
 * `PATCH`, `HEAD` and `DELETE`), under `pm_work_items.view`. Each first finds
 * the upload the caller's own and live (`assertOwnUpload`): anyone else's is
 * the same 404. The last chunk's finish attaches the file and queues its check
 * (`finishUpload`); a stop returns the reservation (`cancelUpload`). Chunks
 * have their own budget (600 a minute per member), never the mutation tier's.
 * A 404 while the deployment's `PM_FILES` is closed.
 */
import type { NextRequest } from 'next/server';

import { assertOwnUpload, cancelUpload, finishUpload } from '@/app-layer/usecases/pm/file-upload';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { refuseCrossSite, sessionUserId, whenPmFilesOpen } from '@/lib/pm/files/http';
import { handleTusRequest } from '@/lib/pm/files/tus';
import { requirePermission } from '@/lib/security/permission-middleware';
import { PM_UPLOAD_CHUNK_LIMIT } from '@/lib/security/rate-limit';

type Params = { tenantSlug: string; uploadId: string };

export const PATCH = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<Params>('pm_work_items.view', async (req: NextRequest, { params }, ctx) => {
            refuseCrossSite(req);
            await assertOwnUpload(ctx, params.uploadId);
            return handleTusRequest(req, () => finishUpload(ctx, params.uploadId));
        }),
    ),
    { rateLimit: { config: PM_UPLOAD_CHUNK_LIMIT, scope: 'pm-upload-chunk', getUserId: sessionUserId } },
);

export const DELETE = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<Params>('pm_work_items.view', async (req: NextRequest, { params }, ctx) => {
            refuseCrossSite(req);
            const outcome = await cancelUpload(ctx, params.uploadId);
            if (!outcome.cancelled) return jsonResponse(outcome);
            return new Response(null, { status: 204, headers: { 'Tus-Resumable': '1.0.0' } });
        }),
    ),
);

export const HEAD = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<Params>('pm_work_items.view', async (req: NextRequest, { params }, ctx) => {
            await assertOwnUpload(ctx, params.uploadId);
            return handleTusRequest(req, async () => {});
        }),
    ),
);
