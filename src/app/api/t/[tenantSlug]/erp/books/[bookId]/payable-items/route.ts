import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpPayableItemsQuery } from '@/app-layer/schemas/erp/payment-batches.schemas';
import { listErpPayableItems } from '@/app-layer/usecases/erp/payment-payables';

type Params = { tenantSlug: string; bookId: string };

/** What a batch may pay: open supplier items, or approved tax and salary amounts. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await listErpPayableItems(ctx, bookId, ErpPayableItemsQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);
