import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { linkErpSupplierToVendor } from '@/app-layer/usecases/erp/master-records';
import { ErpSupplierVendorLinkBody } from '@/app-layer/schemas/erp/master-records.schemas';

/** Link an unlinked supplier to its Vendor; a linked supplier never moves (P14.1). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; supplierId: string }>('erp_accounting.records_manage', async (req: NextRequest, { params }, ctx) => {
        const { supplierId } = await params;
        const body = ErpSupplierVendorLinkBody.parse(await req.json());
        return jsonResponse(await linkErpSupplierToVendor(ctx, supplierId, body.vendorId, body.expectedVersion));
    }),
);
