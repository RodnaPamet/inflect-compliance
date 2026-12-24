/**
 * Restore a deleted page with the pages deleted with it (POST), through the
 * group's root only. (Islestone module A24; Islestone's route of the same
 * path, sub-phase 4.1a, same licensor.) Under `pm_pages.delete`, the key that
 * deletes; the usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { restorePage } from '@/app-layer/usecases/pm/page';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; pageId: string }>('pm_pages.delete', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await restorePage(ctx, params.pageId));
    }),
);
