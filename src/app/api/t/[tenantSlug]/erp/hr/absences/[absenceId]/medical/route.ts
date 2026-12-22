import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { readMedical, saveMedical } from '@/app-layer/usecases/erp/hr/absences';
import { ErpAbsenceMedicalBody } from '@/app-layer/schemas/erp/hr-absences.schemas';

type Params = { tenantSlug: string; absenceId: string };

/** The certificate and the medical note, for `erp.medical_view` (P22.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { absenceId } = await params;
        return jsonResponse(await readMedical(ctx, absenceId));
    }),
);

/** Save the certificate and the medical note (P22.3). */
export const PUT = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { absenceId } = await params;
        const body = ErpAbsenceMedicalBody.parse(await req.json());
        return jsonResponse(await saveMedical(ctx, absenceId, body));
    }),
);
