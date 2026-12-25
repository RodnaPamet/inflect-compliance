import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { listErpPayrollBooks } from '@/app-layer/usecases/erp/hr/payroll/run-views';

type Params = { tenantSlug: string };

/** The books a payroll reader may choose from: id, code and name only (P23). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, _route, ctx) => payResponse(await listErpPayrollBooks(ctx))),
);
