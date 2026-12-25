/**
 * A page's own files, oldest first, and where the reader may attach (Islestone
 * module A32a; Islestone's route of the same path, sub-phase 4.4c, same
 * licensor). GET, `pm_pages.view`. A 404 while the deployment's `PM_FILES` is
 * closed.
 */
import type { NextRequest } from 'next/server';

import { listPageAttachments } from '@/app-layer/usecases/pm/page-attachment';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenPmFilesOpen } from '@/lib/pm/files/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<{ tenantSlug: string; pageId: string }>('pm_pages.view', async (_req: NextRequest, { params }, ctx) => jsonResponse(await listPageAttachments(ctx, params.pageId))),
    ),
);
