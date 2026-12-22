/**
 * Remove one of an item's own files (Islestone module A31b; Islestone's route
 * of the same path, sub-phase 4.4b, same licensor). DELETE,
 * `pm_work_items.edit`; the purge deletes the file 30 days later. A 404 while
 * the deployment's `PM_FILES` is closed.
 */
import type { NextRequest } from 'next/server';

import { removeWorkItemAttachment } from '@/app-layer/usecases/pm/attachment';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenPmFilesOpen } from '@/lib/pm/files/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const DELETE = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<{ tenantSlug: string; workItemId: string; attachmentId: string }>('pm_work_items.edit', async (_req: NextRequest, { params }, ctx) =>
            jsonResponse(await removeWorkItemAttachment(ctx, params.workItemId, params.attachmentId)),
        ),
    ),
);
