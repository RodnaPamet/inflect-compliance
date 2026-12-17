import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getCrmMailThread } from '@/app-layer/usecases/crm/mail-threads';

/**
 * One inbox conversation the caller may see, with its messages oldest first
 * and what the caller may do with it (P08.2). An unseen one is 404.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, threadId: string }>('crm.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmMailThread(ctx, params.threadId));
    }),
);
