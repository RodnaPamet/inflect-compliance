import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listCrmAccountingConnections } from '@/app-layer/usecases/crm/accounting-connections';

/** The accounting connections in use, for finance's linking (P07.2). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.finance_review', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listCrmAccountingConnections(ctx, { includeDisabled: false }));
    }),
);
