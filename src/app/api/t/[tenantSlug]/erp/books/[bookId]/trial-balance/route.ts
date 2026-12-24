import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpTrialBalance } from '@/app-layer/usecases/erp/ledger-reports';
import { ErpTrialBalanceQuery } from '@/app-layer/schemas/erp/ledger.schemas';

type Params = { tenantSlug: string; bookId: string };

/** A book's trial balance over a window of periods, per currency (P15.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpTrialBalanceQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getErpTrialBalance(ctx, bookId, query));
    }),
);
