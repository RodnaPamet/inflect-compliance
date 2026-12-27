import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { reviewErpFilingRules } from '@/app-layer/usecases/erp/filing/packets';
import { ErpFilingRulesReviewBody } from '@/app-layer/schemas/erp/filing-packets.schemas';

type Params = { tenantSlug: string };

/** Record the accountant's answer on exactly the rules read (P19). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, _route, ctx) => {
        const input = ErpFilingRulesReviewBody.parse(await req.json());
        return jsonResponse(await reviewErpFilingRules(ctx, input));
    }),
);
