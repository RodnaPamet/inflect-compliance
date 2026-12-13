import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { rescheduleCrmTask } from '@/app-layer/usecases/crm/tasks';
import { CrmTaskRescheduleBody } from '@/app-layer/schemas/crm/task.schemas';

/**
 * Move the deadline, or take it away; a new deadline is a new due version.
 * Names the version the caller read: a stale one is 409 `CRM_STALE_VERSION`
 * carrying the task as it is now. A task already where the command asks is
 * answered as it is (`replayed: true`), and nothing more is recorded, so a
 * retry is safe.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, taskId: string }>('crm.accounts_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmTaskRescheduleBody);
        return jsonResponse(await rescheduleCrmTask(ctx, params.taskId, body));
    }),
);
