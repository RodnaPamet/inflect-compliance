import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpOutlet, updateErpOutlet } from '@/app-layer/usecases/erp/outlets';
import { ErpOutletUpdateBody } from '@/app-layer/schemas/erp/sales-order.schemas';

type Params = { tenantSlug: string; outletId: string };

/** One outlet (P25.3a). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_inventory.view', async (_req: NextRequest, { params }, ctx) => {
        const { outletId } = await params;
        return jsonResponse(await getErpOutlet(ctx, outletId));
    }),
);

/** Relabel, archive, or change the regime, at the version that was read (P25.3a). */
export const PATCH = withApiErrorHandling(
    requirePermission<Params>('erp_inventory.manage', async (req: NextRequest, { params }, ctx) => {
        const { outletId } = await params;
        const body = ErpOutletUpdateBody.parse(await req.json());
        return jsonResponse(await updateErpOutlet(ctx, outletId, body));
    }),
);
