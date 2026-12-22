import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { listErpPayrollRulesets, reviewErpPayrollRuleset } from '@/app-layer/usecases/erp/hr/payroll/rule-reviews';
import { PayrollBookQuery, PayrollRuleReviewBody } from '@/app-layer/schemas/erp/payroll.schemas';

type Params = { tenantSlug: string };

/** The shipped rule sets and this employer's review of each (P23). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, _c, ctx) => {
        const { bookId } = PayrollBookQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return payResponse(await listErpPayrollRulesets(ctx, bookId));
    }),
);

/** Record the review of one exact rule set; the same review again replays (P23). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_approve', async (req: NextRequest, _c, ctx) => {
        const { bookId, ...input } = PayrollRuleReviewBody.parse(await req.json());
        const review = await reviewErpPayrollRuleset(ctx, bookId, input);
        return payResponse(review, review.replayed ? 200 : 201);
    }),
);
