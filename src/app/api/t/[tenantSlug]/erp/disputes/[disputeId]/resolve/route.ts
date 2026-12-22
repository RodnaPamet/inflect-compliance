import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { resolveErpOpenItemDispute } from '@/app-layer/usecases/erp/open-items';
import { ErpDisputeResolutionBody } from '@/app-layer/schemas/erp/open-items.schemas';

type Params = { tenantSlug: string; disputeId: string };

/** Resolve an open dispute once (P16.3b). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { disputeId } = await params;
        const input = ErpDisputeResolutionBody.parse(await req.json());
        return jsonResponse(await resolveErpOpenItemDispute(ctx, disputeId, input));
    }),
);
