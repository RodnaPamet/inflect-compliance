/**
 * The Deleted view: soft-deleted items the caller may restore, newest first,
 * capped. (Islestone module A2; Islestone's route of the same path, same
 * licensor.) The route asks its key; the usecase asks the module gate and the
 * key again, and every read and write carries project visibility.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listDeletedWorkItems } from '@/app-layer/usecases/pm/work-item';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_work_items.delete', async (_req: NextRequest, _args, ctx) => {
        return jsonResponse(await listDeletedWorkItems(ctx));
    }),
);
