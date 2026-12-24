import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { prepareErpCostPolicy } from '@/app-layer/usecases/erp/costing/setup';
import { ErpCostPolicyBody } from '@/app-layer/schemas/erp/costing.schemas';

type Params = { tenantSlug: string; bookId: string };

/** Prepare how stock is costed from a day on; another person approves it (P26.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const body = ErpCostPolicyBody.parse(await req.json());
        const r = await prepareErpCostPolicy(ctx, bookId, body);
        return jsonResponse(r, { status: r.replayed ? 200 : 201 });
    }),
);
