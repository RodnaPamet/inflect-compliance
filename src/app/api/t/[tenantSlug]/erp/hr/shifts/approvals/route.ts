import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { approveShifts } from '@/app-layer/usecases/erp/hr/shifts';
import { ErpShiftApprovalsBody } from '@/app-layer/schemas/erp/hr-time.schemas';

type Params = { tenantSlug: string };

/** Approve worked shifts, one outcome per id (P22.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.approve', async (req: NextRequest, _c, ctx) => {
        const body = ErpShiftApprovalsBody.parse(await req.json());
        return jsonResponse(await approveShifts(ctx, body));
    }),
);
