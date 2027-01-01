import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { updateErpCostClass } from '@/app-layer/usecases/erp/costing/setup';
import { ErpCostClassChangeBody } from '@/app-layer/schemas/erp/costing.schemas';

type Params = { tenantSlug: string; classId: string };

/** Rename a cost class, or stop or resume its use (P26.1). */
export const PATCH = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { classId } = await params;
        const body = ErpCostClassChangeBody.parse(await req.json());
        return jsonResponse(await updateErpCostClass(ctx, classId, body));
    }),
);
