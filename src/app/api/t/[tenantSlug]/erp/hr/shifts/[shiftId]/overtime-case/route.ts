import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { recordOvertimeCase } from '@/app-layer/usecases/erp/hr/overtime';
import { OvertimeCaseBody } from '@/app-layer/schemas/erp/labour-limits.schemas';

type Params = { tenantSlug: string; shiftId: string };

/** Which case of the Labour Code a shift's overtime was for, and its order (P32.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { shiftId } = await params;
        const body = OvertimeCaseBody.parse(await req.json());
        const made = await recordOvertimeCase(ctx, shiftId, body);
        return jsonResponse(made, { status: made.replayed ? 200 : 201 });
    }),
);
