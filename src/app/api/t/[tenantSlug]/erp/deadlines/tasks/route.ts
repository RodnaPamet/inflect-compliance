import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { openErpDutyTask } from '@/app-layer/usecases/erp/duties';
import { ErpDutyTaskBody } from '@/app-layer/schemas/erp/checks.schemas';

type Params = { tenantSlug: string };

/** Open a duty as a task in the shared list, once (P30). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, _route, ctx) => {
        const result = await openErpDutyTask(ctx, ErpDutyTaskBody.parse(await req.json()));
        return jsonResponse(result, { status: result.opened ? 201 : 200 });
    }),
);
