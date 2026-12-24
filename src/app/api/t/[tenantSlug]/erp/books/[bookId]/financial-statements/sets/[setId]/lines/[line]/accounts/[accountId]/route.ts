import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpStatementLineEntries } from '@/app-layer/usecases/erp/statements/drilldown';
import { ErpStatementLedgerQuery } from '@/app-layer/schemas/erp/statements.schemas';

type Params = { tenantSlug: string; bookId: string; setId: string; line: string; accountId: string };

/** The ledger entries of one account behind a line, over the year (P18.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId, setId, line, accountId } = await params;
        const query = ErpStatementLedgerQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getErpStatementLineEntries(ctx, bookId, setId, line, accountId, query));
    }),
);
