import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { voidShift } from '@/app-layer/usecases/erp/hr/shifts';
import { ErpShiftVoidBody } from '@/app-layer/schemas/erp/hr-time.schemas';

type Params = { tenantSlug: string; shiftId: string };

/** Take a shift out of the count (P22.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { shiftId } = await params;
        const body = ErpShiftVoidBody.parse(await req.json());
        return jsonResponse(await voidShift(ctx, shiftId, body));
    }),
);
