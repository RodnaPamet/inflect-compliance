import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { confirmShifts } from '@/app-layer/usecases/erp/hr/shifts';
import { ErpShiftConfirmationsBody } from '@/app-layer/schemas/erp/hr-time.schemas';

type Params = { tenantSlug: string };

/** Confirm planned shifts as worked, one outcome per id (P22.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, _c, ctx) => {
        const body = ErpShiftConfirmationsBody.parse(await req.json());
        return jsonResponse(await confirmShifts(ctx, body));
    }),
);
