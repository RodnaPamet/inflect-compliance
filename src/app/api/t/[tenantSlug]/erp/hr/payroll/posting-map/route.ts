import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { readErpPayrollPostingMap, setErpPayrollPostingMap } from '@/app-layer/usecases/erp/hr/payroll/posting-maps';
import { PayrollBookQuery, PayrollPostingMapBody } from '@/app-layer/schemas/erp/payroll.schemas';

type Params = { tenantSlug: string };

/** Which account each part of payroll is posted to (P23). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, _c, ctx) => {
        const { bookId } = PayrollBookQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return payResponse(await readErpPayrollPostingMap(ctx, bookId));
    }),
);

/** Set the accounts as a new map; the usecase asks the accounting key too (P23). */
export const PUT = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_prepare', async (req: NextRequest, _c, ctx) => {
        const { bookId, ...input } = PayrollPostingMapBody.parse(await req.json());
        return payResponse(await setErpPayrollPostingMap(ctx, bookId, input));
    }),
);
