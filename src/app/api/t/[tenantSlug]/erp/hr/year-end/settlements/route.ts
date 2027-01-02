import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { YearSettlementBody } from '@/app-layer/schemas/erp/payroll-year-end.schemas';
import { prepareYearSettlement } from '@/app-layer/usecases/erp/hr/year-end/settlements';

type Params = { tenantSlug: string };

/** Work one person's year out from approved pay and the papers typed here (P32.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_prepare', async (req: NextRequest, _args, ctx) => {
        const { commandId, ...input } = YearSettlementBody.parse(await req.json());
        const made = await prepareYearSettlement(ctx, { ...input, commandId: commandId ?? req.headers.get('idempotency-key') ?? '' });
        return payResponse(made, made.replayed ? 200 : 201);
    }),
);
