import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { readErpRestoreStanding } from '@/app-layer/usecases/erp/restore-hold';

type Params = { tenantSlug: string };

/** Whether ERP is on hold after a restore, and what its last checks found (Inflect Business P27). Only the operator places a hold. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await readErpRestoreStanding(ctx));
    }),
);
