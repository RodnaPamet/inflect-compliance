import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { editCrmTask, getCrmTask } from '@/app-layer/usecases/crm/tasks';
import { CrmTaskEditBody } from '@/app-layer/schemas/crm/task.schemas';

/**
 * One CRM task, and a change to its title or description naming the version
 * the caller read. Its status, assignee and deadline change only through the
 * command routes beside this one.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, taskId: string }>('crm.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmTask(ctx, params.taskId));
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, taskId: string }>('crm.accounts_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmTaskEditBody);
        return jsonResponse(await editCrmTask(ctx, params.taskId, body));
    }),
);
