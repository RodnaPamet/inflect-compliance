import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { writeStatementFile } from '@/app-layer/usecases/erp/hr/year-end/statements';

type Params = { tenantSlug: string; statementId: string };

/** Write НАП's own file of an approved statement, or find the one written before (P32.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_prepare', async (_req: NextRequest, { params }, ctx) => {
        const { statementId } = await params;
        return payResponse(await writeStatementFile(ctx, statementId));
    }),
);
