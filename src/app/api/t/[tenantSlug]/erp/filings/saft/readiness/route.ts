import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpSaftReadiness } from '@/app-layer/usecases/erp/saft/readiness';
import { ErpSaftReadinessQuery } from '@/app-layer/schemas/erp/saft.schemas';

type Params = { tenantSlug: string };

/** What is still missing before a period's file can be written, an open month included (P19). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        const input = ErpSaftReadinessQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getErpSaftReadiness(ctx, input));
    }),
);
