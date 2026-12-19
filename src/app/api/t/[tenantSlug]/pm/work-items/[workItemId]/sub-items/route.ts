/**
 * A work item's live sub-items, one cursor page in manual order. (Islestone
 * module A2; Islestone's route of the same path, same licensor.) The route
 * asks its key; the usecase asks the module gate and the key again, and every
 * read and write carries project visibility.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listSubItems } from '@/app-layer/usecases/pm/work-item';
import { PageQuerySchema } from '@/app-layer/schemas/pm/work-item.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.view', async (req: NextRequest, { params }, ctx) => {
        const page = PageQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listSubItems(ctx, params.workItemId, page));
    }),
);
