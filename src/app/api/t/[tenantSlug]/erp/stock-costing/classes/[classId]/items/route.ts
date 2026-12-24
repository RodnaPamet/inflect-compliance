import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { assignErpItemCostClass } from '@/app-layer/usecases/erp/costing/setup';
import { ErpItemCostClassBody } from '@/app-layer/schemas/erp/costing.schemas';

type Params = { tenantSlug: string; classId: string };

/** Put items in a cost class (P26.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { classId } = await params;
        const body = ErpItemCostClassBody.parse(await req.json());
        return jsonResponse(await assignErpItemCostClass(ctx, classId, body));
    }),
);
