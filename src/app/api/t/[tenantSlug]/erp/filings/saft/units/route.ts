import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { searchErpSaftUnits } from '@/app-layer/usecases/erp/saft/mappings';
import { ErpSaftUnitsQuery } from '@/app-layer/schemas/erp/saft.schemas';

type Params = { tenantSlug: string };

/** Units of the National Revenue Agency by code or name, for a picker (P19). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        const input = ErpSaftUnitsQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await searchErpSaftUnits(ctx, input));
    }),
);
