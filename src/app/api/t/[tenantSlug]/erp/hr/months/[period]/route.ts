import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getTimeMonth } from '@/app-layer/usecases/erp/hr/months';
import { ErpTimeMonthQuery } from '@/app-layer/schemas/erp/hr-time.schemas';

type Params = { tenantSlug: string; period: string };

/** One month: its approval, or its blockers and preview; `revision` reads an earlier approval (P22.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, { params }, ctx) => {
        const { period } = await params;
        const query = ErpTimeMonthQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getTimeMonth(ctx, period, query));
    }),
);
