import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { rejectErpCostPolicy } from '@/app-layer/usecases/erp/costing/setup';
import { ErpCostCloseBody } from '@/app-layer/schemas/erp/costing.schemas';

type Params = { tenantSlug: string; policyId: string };

/** Close a prepared costing policy unused (P26.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { policyId } = await params;
        const body = ErpCostCloseBody.parse(await req.json());
        return jsonResponse(await rejectErpCostPolicy(ctx, policyId, body));
    }),
);
