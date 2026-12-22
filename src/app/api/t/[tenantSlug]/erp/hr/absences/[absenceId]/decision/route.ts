import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { decideAbsence } from '@/app-layer/usecases/erp/hr/absences';
import { ErpAbsenceDecisionBody } from '@/app-layer/schemas/erp/hr-absences.schemas';

type Params = { tenantSlug: string; absenceId: string };

/** Approve or refuse leave: HR, or the employee's manager today (P22.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.team_view', async (req: NextRequest, { params }, ctx) => {
        const { absenceId } = await params;
        const body = ErpAbsenceDecisionBody.parse(await req.json());
        return jsonResponse(await decideAbsence(ctx, absenceId, body));
    }),
);
