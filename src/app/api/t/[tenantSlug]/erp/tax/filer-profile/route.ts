import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpTaxFiler, saveErpTaxFiler } from '@/app-layer/usecases/erp/tax-rules';
import { ErpTaxBookQuery, ErpTaxFilerBody } from '@/app-layer/schemas/erp/tax.schemas';

/** The filer and submitter written into the files (P17.2): for those who prepare or approve them, which the usecase decides. */
export const GET = withApiErrorHandling(
    requirePermission('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        const input = ErpTaxBookQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getErpTaxFiler(ctx, input));
    }),
);

/** Save the filer and submitter as a new revision (P17.2). */
export const PUT = withApiErrorHandling(
    requirePermission('erp_accounting.accounting_manage', async (req: NextRequest, _route, ctx) => {
        const input = ErpTaxFilerBody.parse(await req.json());
        return jsonResponse(await saveErpTaxFiler(ctx, input));
    }),
);
