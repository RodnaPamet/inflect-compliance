import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { askErpVatNumber, listErpVatChecks } from '@/app-layer/usecases/erp/vat-checks';
import { ErpVatCheckBody, ErpVatCheckQuery } from '@/app-layer/schemas/erp/checks.schemas';

type Params = { tenantSlug: string };

/** The VIES checks of one customer or supplier (P30). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        return jsonResponse(await listErpVatChecks(ctx, ErpVatCheckQuery.parse(Object.fromEntries(req.nextUrl.searchParams))));
    }),
);

/** Ask VIES about a VAT number now. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.records_manage', async (req: NextRequest, _route, ctx) => {
        const result = await askErpVatNumber(ctx, ErpVatCheckBody.parse(await req.json()));
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
