import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { runErpRestoreChecks } from '@/app-layer/usecases/erp/restore-checks';

type Params = { tenantSlug: string };

/** Run the checks after a restore: the workspace owner, asked by the usecase (Inflect Business P27). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await runErpRestoreChecks(ctx));
    }),
);
