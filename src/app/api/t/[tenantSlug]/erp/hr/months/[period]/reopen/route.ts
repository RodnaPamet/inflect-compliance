import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { reopenTimeMonth } from '@/app-layer/usecases/erp/hr/months';
import { ErpTimeMonthReopenBody } from '@/app-layer/schemas/erp/hr-time.schemas';

type Params = { tenantSlug: string; period: string };

/** Reopen an approved month for a named cause (P22.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.approve', async (req: NextRequest, { params }, ctx) => {
        const { period } = await params;
        const body = ErpTimeMonthReopenBody.parse(await req.json());
        return jsonResponse(await reopenTimeMonth(ctx, period, body));
    }),
);
