import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { YearQuery } from '@/app-layer/schemas/erp/payroll-year-end.schemas';
import { getYearPerson } from '@/app-layer/usecases/erp/hr/year-end/views';

type Params = { tenantSlug: string; employeeId: string };

/** What payroll knows of one person's year, for whoever prepares its settlement (P32.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, { params }, ctx) => {
        const { employeeId } = await params;
        return payResponse(await getYearPerson(ctx, employeeId, YearQuery.parse(Object.fromEntries(req.nextUrl.searchParams))));
    }),
);
