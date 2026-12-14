import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { createCrmTask, listCrmTasks } from '@/app-layer/usecases/crm/tasks';
import { CrmTaskCreateBody, CrmTaskListQuery } from '@/app-layer/schemas/crm/task.schemas';

/**
 * CRM's tasks the caller may see (My day is `view=today&assignee=me`), and a
 * new follow-up on an account the caller may see. A repeated
 * `Idempotency-Key` (or `createKey`) with the same task returns the recorded
 * task (200); another task under it is refused (409 `CRM_TASK_KEY_REUSED`).
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.view', async (req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listCrmTasks(ctx, CrmTaskListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.accounts_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmTaskCreateBody);
        const createKey = body.createKey ?? req.headers.get('idempotency-key') ?? undefined;
        const result = await createCrmTask(ctx, { ...body, createKey });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
