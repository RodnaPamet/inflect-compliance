/**
 * One page upload's chunks, resume probe and stop (Islestone module A32a;
 * Islestone's route of the same path, sub-phase 4.4c, same licensor; tus
 * `PATCH`, `HEAD` and `DELETE`), under `pm_pages.view`, as an item's upload's:
 * each first finds the upload the caller's own, live and started for this page;
 * any other is the same 404. Chunks share the items' budget (600 a minute per
 * member). A 404 while the deployment's `PM_FILES` is closed.
 */
import type { NextRequest } from 'next/server';

import { assertOwnUpload, cancelUpload, finishUpload } from '@/app-layer/usecases/pm/file-upload';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { refuseCrossSite, sessionUserId, whenPmFilesOpen } from '@/lib/pm/files/http';
import { handleTusRequest } from '@/lib/pm/files/tus';
import { requirePermission } from '@/lib/security/permission-middleware';
import { PM_UPLOAD_CHUNK_LIMIT } from '@/lib/security/rate-limit';

type Params = { tenantSlug: string; pageId: string; uploadId: string };

export const PATCH = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<Params>('pm_pages.view', async (req: NextRequest, { params }, ctx) => {
            const { pageId, uploadId } = params;
            refuseCrossSite(req);
            await assertOwnUpload(ctx, uploadId, { pageId });
            return handleTusRequest(req, () => finishUpload(ctx, uploadId, { pageId }));
        }),
    ),
    { rateLimit: { config: PM_UPLOAD_CHUNK_LIMIT, scope: 'pm-upload-chunk', getUserId: sessionUserId } },
);

export const DELETE = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<Params>('pm_pages.view', async (req: NextRequest, { params }, ctx) => {
            const { pageId, uploadId } = params;
            refuseCrossSite(req);
            const outcome = await cancelUpload(ctx, uploadId, { pageId });
            if (!outcome.cancelled) return jsonResponse(outcome);
            return new Response(null, { status: 204, headers: { 'Tus-Resumable': '1.0.0' } });
        }),
    ),
);

export const HEAD = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<Params>('pm_pages.view', async (req: NextRequest, { params }, ctx) => {
            const { pageId, uploadId } = params;
            await assertOwnUpload(ctx, uploadId, { pageId });
            return handleTusRequest(req, async () => {});
        }),
    ),
);
