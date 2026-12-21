import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { decideErpAccountingPolicy } from '@/app-layer/usecases/erp/books';
import { ErpPolicyDecisionBody } from '@/app-layer/schemas/erp/books.schemas';

type Params = { tenantSlug: string; policyId: string };

/** Approve or reject a drafted policy revision; never by its drafter (P14.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { policyId } = await params;
        const body = ErpPolicyDecisionBody.parse(await req.json());
        return jsonResponse(await decideErpAccountingPolicy(ctx, policyId, body));
    }),
);
