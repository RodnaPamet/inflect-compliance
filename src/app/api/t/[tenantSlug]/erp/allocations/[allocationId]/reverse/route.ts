import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { reverseErpAllocation } from '@/app-layer/usecases/erp/open-items';
import { ErpAllocationReversalBody } from '@/app-layer/schemas/erp/open-items.schemas';

type Params = { tenantSlug: string; allocationId: string };

/** Reverse an allocation; both items open again (P16.3b). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { allocationId } = await params;
        const input = ErpAllocationReversalBody.parse(await req.json());
        return jsonResponse(await reverseErpAllocation(ctx, allocationId, input));
    }),
);
