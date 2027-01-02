import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpYearEnd } from '@/app-layer/usecases/erp/year-end/overview';
import { ErpYearEndQuery } from '@/app-layer/schemas/erp/year-end.schemas';

type Params = { tenantSlug: string; bookId: string };

/** A year's end: the count, the activity report, the tax return, the statements and the owner's decision (P35). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const { fiscalYear } = ErpYearEndQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getErpYearEnd(ctx, bookId, fiscalYear));
    }),
);
