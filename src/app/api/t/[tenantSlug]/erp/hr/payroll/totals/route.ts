import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { readApprovedPayrollTotals } from '@/app-layer/usecases/erp/hr/payroll/shared-totals';
import { PayrollTotalsQuery } from '@/app-layer/schemas/erp/payroll.schemas';

type Params = { tenantSlug: string };

/** An approved month's totals for accounting, withheld when too few people were paid (P23). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _c, ctx) => {
        const query = PayrollTotalsQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return payResponse(await readApprovedPayrollTotals(ctx, query));
    }),
);
