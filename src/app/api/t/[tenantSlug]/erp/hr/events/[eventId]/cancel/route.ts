import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { cancelEmploymentEvent } from '@/app-layer/usecases/erp/hr/events';
import { HrVersionBody } from '@/app-layer/schemas/erp/hr-events.schemas';

type Params = { tenantSlug: string; eventId: string };

/** Withdraw an event nothing was filed for (P22.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { eventId } = await params;
        const body = HrVersionBody.parse(await req.json());
        return jsonResponse(await cancelEmploymentEvent(ctx, eventId, body));
    }),
);
