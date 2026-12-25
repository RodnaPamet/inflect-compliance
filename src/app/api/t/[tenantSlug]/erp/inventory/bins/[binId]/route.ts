import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { updateErpBin } from '@/app-layer/usecases/erp/warehouses';
import { ErpBinUpdateBody } from '@/app-layer/schemas/erp/inventory.schemas';

/** Take a bin out of use, or bring it back; its code and use stay (P25.1a). */
export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; binId: string }>('erp_inventory.manage', async (req: NextRequest, { params }, ctx) => {
        const { binId } = await params;
        const body = ErpBinUpdateBody.parse(await req.json());
        return jsonResponse(await updateErpBin(ctx, binId, body));
    }),
);
