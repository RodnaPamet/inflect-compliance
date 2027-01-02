import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { YearStatementResultBody } from '@/app-layer/schemas/erp/payroll-year-end.schemas';
import { recordStatementResult } from '@/app-layer/usecases/erp/hr/year-end/statements';

type Params = { tenantSlug: string; statementId: string };

/** Record what НАП answered to the whole file (P32.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_prepare', async (req: NextRequest, { params }, ctx) => {
        const { statementId } = await params;
        return payResponse(await recordStatementResult(ctx, statementId, YearStatementResultBody.parse(await req.json())));
    }),
);
