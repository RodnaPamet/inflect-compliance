import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getCrmLead } from '@/app-layer/usecases/crm/leads';

/**
 * One lead the caller may see.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, leadId: string }>('crm.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmLead(ctx, params.leadId));
    }),
);
