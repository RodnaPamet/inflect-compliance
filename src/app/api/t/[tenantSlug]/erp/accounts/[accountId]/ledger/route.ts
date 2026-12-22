import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpAccountLedger } from '@/app-layer/usecases/erp/ledger-reports';
import { ErpAccountLedgerQuery } from '@/app-layer/schemas/erp/ledger.schemas';

type Params = { tenantSlug: string; accountId: string };

/** One account's posted lines with running balances and turnover (P15.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { accountId } = await params;
        const query = ErpAccountLedgerQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getErpAccountLedger(ctx, accountId, query));
    }),
);
