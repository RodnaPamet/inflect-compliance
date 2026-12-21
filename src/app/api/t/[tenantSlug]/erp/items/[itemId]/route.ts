import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { updateErpItem } from '@/app-layer/usecases/erp/master-records';
import { ErpItemUpdateBody } from '@/app-layer/schemas/erp/master-records.schemas';

/** Change an ERP item; its SKU and unit stay (P14.1). */
export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; itemId: string }>('erp_accounting.records_manage', async (req: NextRequest, { params }, ctx) => {
        const { itemId } = await params;
        const body = ErpItemUpdateBody.parse(await req.json());
        return jsonResponse(await updateErpItem(ctx, itemId, body));
    }),
);
