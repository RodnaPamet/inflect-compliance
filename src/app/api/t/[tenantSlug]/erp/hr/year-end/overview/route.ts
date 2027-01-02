import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { YearQuery } from '@/app-layer/schemas/erp/payroll-year-end.schemas';
import { getYearOverview } from '@/app-layer/usecases/erp/hr/year-end/views';

type Params = { tenantSlug: string };

/** An employer's year: who was paid, where each settlement stands, what is owed and what was filed (P32.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, _args, ctx) => {
        return payResponse(await getYearOverview(ctx, YearQuery.parse(Object.fromEntries(req.nextUrl.searchParams))));
    }),
);
