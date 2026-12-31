import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { escalateEmploymentEvent } from '@/app-layer/usecases/erp/hr/events';
import { HrEscalationBody } from '@/app-layer/schemas/erp/hr-events.schemas';

type Params = { tenantSlug: string; eventId: string };

/** Record the labour inspectorate reference that lets a late event go on (P22.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { eventId } = await params;
        const body = HrEscalationBody.parse(await req.json());
        return jsonResponse(await escalateEmploymentEvent(ctx, eventId, body));
    }),
);
