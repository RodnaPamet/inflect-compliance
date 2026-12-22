import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpPaymentBatchBody, ErpPaymentBatchesQuery } from '@/app-layer/schemas/erp/payment-batches.schemas';
import { createErpPaymentBatch, listErpPaymentBatches } from '@/app-layer/usecases/erp/payment-batches';

type Params = { tenantSlug: string; bookId: string };

/** The payment batches of a book, newest first. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await listErpPaymentBatches(ctx, bookId, ErpPaymentBatchesQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

/** Prepare a batch. What it pays is held from now on; nothing leaves. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await createErpPaymentBatch(ctx, bookId, ErpPaymentBatchBody.parse(await req.json())));
    }),
);
