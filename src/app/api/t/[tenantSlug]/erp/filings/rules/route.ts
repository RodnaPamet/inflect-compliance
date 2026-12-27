import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpFilingRules } from '@/app-layer/usecases/erp/filing/packets';
import { ErpFilingPeriodQuery } from '@/app-layer/schemas/erp/filing-packets.schemas';

type Params = { tenantSlug: string };

/** The dated rules of a service and period, and whether an accountant approved them (P19). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        const input = ErpFilingPeriodQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getErpFilingRules(ctx, input));
    }),
);
