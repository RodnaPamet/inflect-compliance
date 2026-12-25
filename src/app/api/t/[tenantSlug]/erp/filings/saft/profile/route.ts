import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpSaftProfile, saveErpSaftProfile } from '@/app-layer/usecases/erp/saft/profile';
import { ErpSaftBookQuery, ErpSaftProfileBody } from '@/app-layer/schemas/erp/saft.schemas';

type Params = { tenantSlug: string };

/** What the SAF-T file says about the company itself (P19). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        const input = ErpSaftBookQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getErpSaftProfile(ctx, input));
    }),
);

/** State the company's details for the file. The newest revision is the one used; the same details again change nothing. */
export const PUT = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, _route, ctx) => {
        const input = ErpSaftProfileBody.parse(await req.json());
        return jsonResponse(await saveErpSaftProfile(ctx, input));
    }),
);
