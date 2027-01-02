import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpCitProfile, saveErpCitProfile } from '@/app-layer/usecases/erp/cit/profile';
import { ErpCitBookQuery, ErpCitProfileBody } from '@/app-layer/schemas/erp/cit.schemas';

type Params = { tenantSlug: string };

/** What the yearly tax return says about the company itself, personal numbers by their last four digits (P35). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        const input = ErpCitBookQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getErpCitProfile(ctx, input));
    }),
);

/** State the company's details for the return. The newest revision is the one used; the same details again change nothing. */
export const PUT = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, _route, ctx) => {
        const input = ErpCitProfileBody.parse(await req.json());
        return jsonResponse(await saveErpCitProfile(ctx, input));
    }),
);
