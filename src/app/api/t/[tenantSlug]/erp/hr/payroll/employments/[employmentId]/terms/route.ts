import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { listErpPayTerms, recordErpPayTerms } from '@/app-layer/usecases/erp/hr/payroll/pay-terms';
import { PayTermsBody } from '@/app-layer/schemas/erp/payroll.schemas';

type Params = { tenantSlug: string; employmentId: string };

/** How one person is insured, each version by month (P23). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { employmentId } = await params;
        return payResponse(await listErpPayTerms(ctx, employmentId));
    }),
);

/** Record how a person is insured from a month on (P23). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_prepare', async (req: NextRequest, { params }, ctx) => {
        const { employmentId } = await params;
        const body = PayTermsBody.parse(await req.json());
        const terms = await recordErpPayTerms(ctx, employmentId, body);
        return payResponse(terms, terms.replayed ? 200 : 201);
    }),
);
