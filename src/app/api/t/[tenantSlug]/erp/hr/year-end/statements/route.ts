import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { YearStatementBody } from '@/app-layer/schemas/erp/payroll-year-end.schemas';
import { prepareYearStatement } from '@/app-layer/usecases/erp/hr/year-end/statements';

type Params = { tenantSlug: string };

/** Prepare the yearly statement of pay and tax, or what changed of it since (P32.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_prepare', async (req: NextRequest, _args, ctx) => {
        const { commandId, ...input } = YearStatementBody.parse(await req.json());
        const made = await prepareYearStatement(ctx, { ...input, commandId: commandId ?? req.headers.get('idempotency-key') ?? '' });
        return payResponse(made, made.replayed ? 200 : 201);
    }),
);
