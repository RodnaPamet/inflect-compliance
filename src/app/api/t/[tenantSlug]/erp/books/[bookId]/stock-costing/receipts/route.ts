import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpCostedReceipts } from '@/app-layer/usecases/erp/costing/reads';
import { ErpCostedReceiptQuery } from '@/app-layer/schemas/erp/costing.schemas';

type Params = { tenantSlug: string; bookId: string };

/** Valued receipts a late cost may be shared over (P26.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpCostedReceiptQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpCostedReceipts(ctx, bookId, query));
    }),
);
