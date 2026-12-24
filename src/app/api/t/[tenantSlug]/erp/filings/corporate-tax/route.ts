import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpCitYear } from '@/app-layer/usecases/erp/cit/year';
import { ErpCitYearQuery } from '@/app-layer/schemas/erp/cit.schemas';

type Params = { tenantSlug: string };

/** A tax year: what was stated, and its corporate tax row by row where the books are closed far enough (P19). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        const input = ErpCitYearQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getErpCitYear(ctx, input));
    }),
);
