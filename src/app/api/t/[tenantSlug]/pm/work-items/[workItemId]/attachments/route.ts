/**
 * An item's own files, oldest first, and where the reader may attach
 * (Islestone module A31b; Islestone's route of the same path, sub-phase 4.4b,
 * same licensor). GET, `pm_work_items.view`. A 404 while the deployment's
 * `PM_FILES` is closed.
 */
import type { NextRequest } from 'next/server';

import { listWorkItemAttachments } from '@/app-layer/usecases/pm/attachment';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenPmFilesOpen } from '@/lib/pm/files/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.view', async (_req: NextRequest, { params }, ctx) =>
            jsonResponse(await listWorkItemAttachments(ctx, params.workItemId)),
        ),
    ),
);
