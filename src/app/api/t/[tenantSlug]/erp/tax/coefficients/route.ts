import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpTaxCoefficients, recordErpTaxCoefficient } from '@/app-layer/usecases/erp/tax-rules';
import { ErpTaxBookQuery, ErpTaxCoefficientBody } from '@/app-layer/schemas/erp/tax.schemas';

/** The partial credit coefficients of a book, by year (P17.1). */
export const GET = withApiErrorHandling(
    requirePermission('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        const input = ErpTaxBookQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpTaxCoefficients(ctx, input));
    }),
);

/** Record a year's partial credit coefficient (P17.1). */
export const POST = withApiErrorHandling(
    requirePermission('erp_accounting.accounting_approve', async (req: NextRequest, _route, ctx) => {
        const input = ErpTaxCoefficientBody.parse(await req.json());
        return jsonResponse(await recordErpTaxCoefficient(ctx, input));
    }),
);
