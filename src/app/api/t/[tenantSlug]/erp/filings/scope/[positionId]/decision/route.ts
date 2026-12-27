import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { decideErpFilingScope } from '@/app-layer/usecases/erp/filing/scope';
import { ErpFilingScopeDecisionBody } from '@/app-layer/schemas/erp/filing-packets.schemas';

type Params = { tenantSlug: string; positionId: string };

/** Approve or decline a stated position (P19). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { positionId } = await params;
        const input = ErpFilingScopeDecisionBody.parse(await req.json());
        return jsonResponse(await decideErpFilingScope(ctx, positionId, input));
    }),
);
