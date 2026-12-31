import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { approveTimeMonth } from '@/app-layer/usecases/erp/hr/months';
import { ErpTimeMonthApprovalBody } from '@/app-layer/schemas/erp/hr-time.schemas';

type Params = { tenantSlug: string; period: string };

/** Approve the month for payroll as previewed (P22.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.approve', async (req: NextRequest, { params }, ctx) => {
        const { period } = await params;
        const body = ErpTimeMonthApprovalBody.parse(await req.json());
        return jsonResponse(await approveTimeMonth(ctx, period, body), { status: 201 });
    }),
);
