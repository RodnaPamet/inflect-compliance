import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listTimeMonths } from '@/app-layer/usecases/erp/hr/months';
import { ErpTimeMonthListQuery } from '@/app-layer/schemas/erp/hr-time.schemas';

type Params = { tenantSlug: string };

/** The months of time and whether each is approved for payroll (P22.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, _c, ctx) => {
        const query = ErpTimeMonthListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listTimeMonths(ctx, query));
    }),
);
