import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpFilingScopeInForce } from '@/app-layer/usecases/erp/filing/scope';
import { ErpFilingPeriodQuery } from '@/app-layer/schemas/erp/filing-packets.schemas';

type Params = { tenantSlug: string };

/** The decision in force for one period, or null (P19). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        const input = ErpFilingPeriodQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getErpFilingScopeInForce(ctx, input));
    }),
);
