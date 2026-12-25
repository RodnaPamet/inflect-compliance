import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { reviewErpTaxRules } from '@/app-layer/usecases/erp/tax-rules';
import { ErpTaxRulesReviewBody } from '@/app-layer/schemas/erp/tax.schemas';

/** Record the accountant's review of a period's VAT rules (P17.1). */
export const POST = withApiErrorHandling(
    requirePermission('erp_accounting.accounting_approve', async (req: NextRequest, _route, ctx) => {
        const input = ErpTaxRulesReviewBody.parse(await req.json());
        return jsonResponse(await reviewErpTaxRules(ctx, input));
    }),
);
