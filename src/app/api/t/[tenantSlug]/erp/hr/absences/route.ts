import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listAbsences, recordAbsence } from '@/app-layer/usecases/erp/hr/absences';
import { ErpAbsenceListQuery, ErpAbsenceRecordBody } from '@/app-layer/schemas/erp/hr-absences.schemas';

/** Absences as HR reads them; without `erp.medical_view` sickness reads RESTRICTED (P22.3). */
export const GET = withApiErrorHandling(
    requirePermission('erp_hr.view', async (req: NextRequest, _args, ctx) => {
        const query = ErpAbsenceListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listAbsences(ctx, query));
    }),
);

/** HR asks for leave on somebody's behalf, or records sickness (P22.3). */
export const POST = withApiErrorHandling(
    requirePermission('erp_hr.manage', async (req: NextRequest, _args, ctx) => {
        const body = ErpAbsenceRecordBody.parse(await req.json());
        const made = await recordAbsence(ctx, body);
        return jsonResponse(made, { status: made.replayed ? 200 : 201 });
    }),
);
