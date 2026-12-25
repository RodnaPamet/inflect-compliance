import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpSaftParties } from '@/app-layer/usecases/erp/saft/profile';
import { ErpSaftPartiesQuery } from '@/app-layer/schemas/erp/saft.schemas';

type Params = { tenantSlug: string };

/** Customers or suppliers, and whether the file has an address and a number for each (P19). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        const input = ErpSaftPartiesQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpSaftParties(ctx, input));
    }),
);
