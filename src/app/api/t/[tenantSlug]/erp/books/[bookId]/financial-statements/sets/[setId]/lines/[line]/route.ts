import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpStatementLine } from '@/app-layer/usecases/erp/statements/drilldown';

type Params = { tenantSlug: string; bookId: string; setId: string; line: string };

/** The accounts behind one line of a stored set (P18.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId, setId, line } = await params;
        return jsonResponse(await getErpStatementLine(ctx, bookId, setId, line));
    }),
);
