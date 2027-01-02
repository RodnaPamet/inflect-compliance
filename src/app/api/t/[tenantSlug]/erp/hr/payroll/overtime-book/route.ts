import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { readErpOvertimeBook } from '@/app-layer/usecases/erp/hr/payroll/overtime-book';
import { OvertimeBookQuery } from '@/app-layer/schemas/erp/labour-limits.schemas';

type Params = { tenantSlug: string };

/** An employer's book of overtime for a year and its totals; every reading goes on record (P32.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, _c, ctx) => {
        const { bookId, year } = OvertimeBookQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return payResponse(await readErpOvertimeBook(ctx, bookId, year));
    }),
);
