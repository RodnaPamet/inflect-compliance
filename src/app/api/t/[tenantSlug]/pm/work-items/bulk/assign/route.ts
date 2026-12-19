/**
 * Assign at most 100 work items to one member, or clear their assignee.
 * (Islestone module A2b; Islestone's route of the same path, same licensor.)
 * The route asks its key; the usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { bulkAssignWorkItems } from '@/app-layer/usecases/pm/work-item-bulk';
import { BulkWorkItemAssignSchema } from '@/app-layer/schemas/pm/work-item.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_work_items.assign', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, BulkWorkItemAssignSchema);
        return jsonResponse(await bulkAssignWorkItems(ctx, input));
    }),
);
