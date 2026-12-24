import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpStatement } from '@/app-layer/usecases/erp/open-items';
import { ErpStatementQuery } from '@/app-layer/schemas/erp/open-items.schemas';

type Params = { tenantSlug: string; bookId: string };

/** One customer's or supplier's statement between two days (P16.3b). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const input = ErpStatementQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getErpStatement(ctx, bookId, input));
    }),
);
