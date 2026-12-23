import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { assignErpWarehouseBook } from '@/app-layer/usecases/erp/costing/setup';
import { ErpWarehouseBookBody } from '@/app-layer/schemas/erp/costing.schemas';

type Params = { tenantSlug: string; bookId: string };

/** Put a warehouse in this company's books, for good (P26.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const body = ErpWarehouseBookBody.parse(await req.json());
        return jsonResponse(await assignErpWarehouseBook(ctx, bookId, body));
    }),
);
