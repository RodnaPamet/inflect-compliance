import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { cancelAbsence } from '@/app-layer/usecases/erp/hr/absences';
import { ErpAbsenceCancelBody } from '@/app-layer/schemas/erp/hr-absences.schemas';

type Params = { tenantSlug: string; absenceId: string };

/** Withdraw one's own request, or cancel an absence as HR (P22.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.team_view', async (req: NextRequest, { params }, ctx) => {
        const { absenceId } = await params;
        const body = ErpAbsenceCancelBody.parse(await req.json());
        return jsonResponse(await cancelAbsence(ctx, absenceId, body));
    }),
);
