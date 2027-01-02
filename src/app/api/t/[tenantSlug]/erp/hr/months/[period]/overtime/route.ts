import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { readOvertimeMonth } from '@/app-layer/usecases/erp/hr/overtime';
import { OvertimeMonthQuery } from '@/app-layer/schemas/erp/labour-limits.schemas';

type Params = { tenantSlug: string; period: string };

/** A month's overtime against the Labour Code's limits, person by person (P32.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, { params }, ctx) => {
        const { period } = await params;
        const query = OvertimeMonthQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await readOvertimeMonth(ctx, period, query));
    }),
);
