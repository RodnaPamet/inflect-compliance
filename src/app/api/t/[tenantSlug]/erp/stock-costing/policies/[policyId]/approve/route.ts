import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { approveErpCostPolicy } from '@/app-layer/usecases/erp/costing/setup';
import { ErpCostDecisionBody } from '@/app-layer/schemas/erp/costing.schemas';

type Params = { tenantSlug: string; policyId: string };

/** Approve a costing policy; never by who prepared it (P26.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { policyId } = await params;
        const body = ErpCostDecisionBody.parse(await req.json());
        return jsonResponse(await approveErpCostPolicy(ctx, policyId, body));
    }),
);
