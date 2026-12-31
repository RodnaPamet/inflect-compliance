import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpBankMovements } from '@/app-layer/usecases/erp/bank-matches';
import { ErpBankMovementsQuery } from '@/app-layer/schemas/erp/bank.schemas';

type Params = { tenantSlug: string; bookId: string };

/** A book's bank transactions and what of each is unmatched (P20.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await listErpBankMovements(ctx, bookId, ErpBankMovementsQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);
