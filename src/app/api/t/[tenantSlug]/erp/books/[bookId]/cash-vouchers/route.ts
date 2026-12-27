import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpCashVoucherBody, ErpCashVouchersQuery } from '@/app-layer/schemas/erp/cash.schemas';
import { listErpCashVouchers, proposeErpCashVoucher } from '@/app-layer/usecases/erp/cash-vouchers';

type Params = { tenantSlug: string; bookId: string };

/** The cash vouchers of a book, newest first (P21). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await listErpCashVouchers(ctx, bookId, ErpCashVouchersQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

/** Record a cash voucher for somebody else to decide. It is not a fiscal receipt. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await proposeErpCashVoucher(ctx, bookId, ErpCashVoucherBody.parse(await req.json())));
    }),
);
