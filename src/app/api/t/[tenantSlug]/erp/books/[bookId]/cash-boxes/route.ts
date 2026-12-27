import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpCashBoxBody, ErpCashBoxesQuery } from '@/app-layer/schemas/erp/cash.schemas';
import { createErpCashBox, listErpCashBoxes } from '@/app-layer/usecases/erp/cash-boxes';

type Params = { tenantSlug: string; bookId: string };

/** The cash boxes of a book, with what each holds in the ledger (P21). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await listErpCashBoxes(ctx, bookId, ErpCashBoxesQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

/** Open a cash box on a cash account, with its custodian. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await createErpCashBox(ctx, bookId, ErpCashBoxBody.parse(await req.json())));
    }),
);
