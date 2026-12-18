/**
 * Set or clear the due date of at most 100 work items. (Islestone module A2b;
 * Islestone's route of the same path, same licensor.) The route asks its key;
 * the usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { bulkSetWorkItemDueDate } from '@/app-layer/usecases/pm/work-item-bulk';
import { BulkWorkItemDueDateSchema } from '@/app-layer/schemas/pm/work-item.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_work_items.edit', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, BulkWorkItemDueDateSchema);
        return jsonResponse(await bulkSetWorkItemDueDate(ctx, input));
    }),
);
