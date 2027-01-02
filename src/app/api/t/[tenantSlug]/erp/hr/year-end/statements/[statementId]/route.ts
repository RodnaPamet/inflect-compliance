import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { getYearStatement } from '@/app-layer/usecases/erp/hr/year-end/views';

type Params = { tenantSlug: string; statementId: string };

/** One yearly statement: everybody it holds, its sums and its files (P32.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { statementId } = await params;
        return payResponse(await getYearStatement(ctx, statementId));
    }),
);
