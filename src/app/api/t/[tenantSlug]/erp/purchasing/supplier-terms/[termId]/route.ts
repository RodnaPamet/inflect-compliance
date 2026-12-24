import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { updateErpSupplierItemTerm } from '@/app-layer/usecases/erp/supplier-terms';
import { ErpSupplierTermUpdateBody } from '@/app-layer/schemas/erp/inventory.schemas';

/** Change a supplier's terms for an item, or take them out of use (P25.1a). */
export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; termId: string }>('erp_inventory.purchasing', async (req: NextRequest, { params }, ctx) => {
        const { termId } = await params;
        const body = ErpSupplierTermUpdateBody.parse(await req.json());
        return jsonResponse(await updateErpSupplierItemTerm(ctx, termId, body));
    }),
);
