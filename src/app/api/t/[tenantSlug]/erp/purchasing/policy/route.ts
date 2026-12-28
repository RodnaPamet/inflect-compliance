import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpPurchasingPolicy, setErpPurchasingPolicy } from '@/app-layer/usecases/erp/supplier-terms';
import { ErpPurchasingPolicyBody } from '@/app-layer/schemas/erp/inventory.schemas';

/** How far a bill may differ from what was ordered before a person reviews it (P25.1a), and who confirms a sales order (P25.3e). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.view', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await getErpPurchasingPolicy(ctx));
    }),
);

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = ErpPurchasingPolicyBody.parse(await req.json());
        return jsonResponse(await setErpPurchasingPolicy(ctx, body));
    }),
);
