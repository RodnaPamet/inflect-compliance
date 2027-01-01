import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpRestoreReleaseBody } from '@/app-layer/schemas/erp/cutover.schemas';
import { releaseErpRestoreHold } from '@/app-layer/usecases/erp/restore-checks';

type Params = { tenantSlug: string };

/** Release ERP after a restore, once every check passes (Inflect Business P27). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, _routeArgs, ctx) => {
        const input = ErpRestoreReleaseBody.parse(await req.json());
        return jsonResponse(await releaseErpRestoreHold(ctx, input));
    }),
);
