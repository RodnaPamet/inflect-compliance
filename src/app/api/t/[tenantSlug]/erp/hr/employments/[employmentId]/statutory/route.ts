import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { readStatutory, saveStatutory } from '@/app-layer/usecases/erp/hr/statutory';
import { HrStatutoryBody } from '@/app-layer/schemas/erp/hr-employments.schemas';

type Params = { tenantSlug: string; employmentId: string };

/** The person's legal name, identifier and masked account. The usecase asks for the payroll key. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { employmentId } = await params;
        return jsonResponse(await readStatutory(ctx, employmentId));
    }),
);

/** Record or change them; an account also needs the bank key. */
export const PUT = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { employmentId } = await params;
        const body = HrStatutoryBody.parse(await req.json());
        return jsonResponse(await saveStatutory(ctx, employmentId, body));
    }),
);
