import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { estimateErpCorporateTax } from '@/app-layer/usecases/erp/cit/estimate';
import { ErpCitYearQuery } from '@/app-layer/schemas/erp/cit.schemas';

type Params = { tenantSlug: string };

/** The tax to book before the year is locked (P19). It books nothing: the close takes the entry. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        const input = ErpCitYearQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await estimateErpCorporateTax(ctx, input));
    }),
);
