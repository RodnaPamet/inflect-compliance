import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpTaxRules } from '@/app-layer/usecases/erp/tax-rules';
import { ErpTaxPeriodQuery } from '@/app-layer/schemas/erp/tax.schemas';

/** The VAT rules of a period, with every review of them (P17.1). */
export const GET = withApiErrorHandling(
    requirePermission('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        const input = ErpTaxPeriodQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getErpTaxRules(ctx, input));
    }),
);
