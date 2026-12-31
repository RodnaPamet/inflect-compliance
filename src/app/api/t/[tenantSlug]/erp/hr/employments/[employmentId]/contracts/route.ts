import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { changeContract } from '@/app-layer/usecases/erp/hr/contracts';
import { HrContractChangeBody } from '@/app-layer/schemas/erp/hr-employments.schemas';

type Params = { tenantSlug: string; employmentId: string };

/** Amend or correct the contract as a new version. Changing the pay also needs the payroll key. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { employmentId } = await params;
        const body = HrContractChangeBody.parse(await req.json());
        const employment = await changeContract(ctx, employmentId, body);
        return jsonResponse(employment, { status: employment.replayed ? 200 : 201 });
    }),
);
