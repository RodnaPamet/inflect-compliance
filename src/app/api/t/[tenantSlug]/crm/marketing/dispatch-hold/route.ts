import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { readCrmMarketingDispatchState } from '@/app-layer/usecases/crm/campaign-dispatch';

/**
 * Whether the workspace's campaigns are held (P09.2a2): CRM found the mail
 * sink ahead of it, as after a restore from an older backup, and nothing
 * starts or resumes until a sales manager releases the hold. Shows when CRM
 * last read the sink back, how far, and whether the reader may release it. A
 * marketer, an approver or a sales manager reads it; the route admits every
 * CRM reader.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.view', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await readCrmMarketingDispatchState(ctx));
    }),
);
