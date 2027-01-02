import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { acknowledgeOvertime } from '@/app-layer/usecases/erp/hr/overtime';
import { OvertimeAcknowledgementBody } from '@/app-layer/schemas/erp/labour-limits.schemas';

type Params = { tenantSlug: string; period: string; employmentId: string };

/** Answer, with a reason, for overtime past a limit, so that the month can be approved (P32.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.approve', async (req: NextRequest, { params }, ctx) => {
        const { period, employmentId } = await params;
        const body = OvertimeAcknowledgementBody.parse(await req.json());
        const answered = await acknowledgeOvertime(ctx, period, employmentId, body);
        return jsonResponse(answered, { status: answered.replayed ? 200 : 201 });
    }),
);
