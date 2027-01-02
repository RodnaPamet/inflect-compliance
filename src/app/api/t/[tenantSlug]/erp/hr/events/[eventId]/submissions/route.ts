import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { prepareSubmission } from '@/app-layer/usecases/erp/hr/submissions';
import { HrPrepareBody } from '@/app-layer/schemas/erp/hr-events.schemas';

type Params = { tenantSlug: string; eventId: string };

/** Prepare the event's next register record (P22.2), with what its file states beside the contract (P32.2). Nothing is sent. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { eventId } = await params;
        const input = HrPrepareBody.parse(await req.json().catch(() => ({})));
        return jsonResponse(await prepareSubmission(ctx, eventId, input), { status: 201 });
    }),
);
