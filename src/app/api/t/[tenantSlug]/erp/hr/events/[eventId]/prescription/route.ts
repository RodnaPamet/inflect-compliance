import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { recordPrescription } from '@/app-layer/usecases/erp/hr/events';
import { HrPrescriptionBody } from '@/app-layer/schemas/erp/hr-events.schemas';

type Params = { tenantSlug: string; eventId: string };

/** Record the labour inspectorate's prescription a record past its term is entered on (P32.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { eventId } = await params;
        const body = HrPrescriptionBody.parse(await req.json());
        return jsonResponse(await recordPrescription(ctx, eventId, body));
    }),
);
