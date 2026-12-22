import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpSaftMappings, setErpSaftMappings } from '@/app-layer/usecases/erp/saft/mappings';
import { ErpSaftMappingsBody, ErpSaftMappingsQuery } from '@/app-layer/schemas/erp/saft.schemas';

type Params = { tenantSlug: string };

/** The company's own codes of one kind, what each is set to and what a plain rule suggests (P19). A suggestion is never used until a person sets it. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        const input = ErpSaftMappingsQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpSaftMappings(ctx, input));
    }),
);

/** Set, change or take away mappings of one kind, all of them or none. */
export const PUT = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, _route, ctx) => {
        const input = ErpSaftMappingsBody.parse(await req.json());
        return jsonResponse(await setErpSaftMappings(ctx, input));
    }),
);
