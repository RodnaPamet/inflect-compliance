import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { writeRegisterFile } from '@/app-layer/usecases/erp/hr/register-files';
import { HrEmptyBody } from '@/app-layer/schemas/erp/hr-events.schemas';

type Params = { tenantSlug: string; submissionId: string };

/** Write an approved record as the register's own file, or find the one written before (P32.2). Nothing is sent. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { submissionId } = await params;
        HrEmptyBody.parse(await req.json().catch(() => ({})));
        return payResponse(await writeRegisterFile(ctx, submissionId));
    }),
);
