import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpBankOverview } from '@/app-layer/usecases/erp/bank-reconciliation';
import { ErpBankOverviewQuery } from '@/app-layer/schemas/erp/bank.schemas';

type Params = { tenantSlug: string; bookId: string };

/** What is unmatched, undecided and overdue in a book (P20.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await getErpBankOverview(ctx, bookId, ErpBankOverviewQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);
