/**
 * Ask for a checklist record's held evidence to be scanned again (Islestone module
 * A32d; Islestone's owner decision 462, same licensor). POST,
 * `pm_checklists.view`: whoever sees the file, a person. 202, and the file changes
 * when the scan answers; one re-check per file and hour. A 404 while the
 * deployment's `PM_FILES` is closed.
 */
import type { NextRequest } from 'next/server';

import { filesOfChecklistRecord } from '@/app-layer/usecases/pm/checklist-evidence';
import { requestFileRecheck } from '@/app-layer/usecases/pm/file-allow';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenPmFilesOpen } from '@/lib/pm/files/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const POST = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<{ tenantSlug: string; recordId: string; attachmentId: string }>('pm_checklists.view', async (_req: NextRequest, { params }, ctx) =>
            jsonResponse(await requestFileRecheck(ctx, params.attachmentId, filesOfChecklistRecord(params.recordId)), { status: 202 }),
        ),
    ),
);
