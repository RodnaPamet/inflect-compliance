/**
 * Ask for an item's, or an item comment's, held file to be scanned again (Islestone module
 * A32b; Islestone's `files/[attachmentId]/recheck` route, sub-phase 4.4c, same
 * licensor; its owner decision 462). POST, `pm_work_items.view`: whoever sees the
 * file, a person. 202, and the file changes when the scan answers; one re-check
 * per file and hour. A 404 while the deployment's `PM_FILES` is closed.
 */
import type { NextRequest } from 'next/server';

import { requestFileRecheck } from '@/app-layer/usecases/pm/file-allow';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenPmFilesOpen } from '@/lib/pm/files/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const POST = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<{ tenantSlug: string; attachmentId: string }>('pm_work_items.view', async (_req: NextRequest, { params }, ctx) =>
            jsonResponse(await requestFileRecheck(ctx, params.attachmentId), { status: 202 }),
        ),
    ),
);
