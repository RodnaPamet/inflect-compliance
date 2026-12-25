import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { approveSubmission } from '@/app-layer/usecases/erp/hr/submissions';
import { HrVersionBody } from '@/app-layer/schemas/erp/hr-events.schemas';

type Params = { tenantSlug: string; submissionId: string };

/** Approve a checked register record somebody else prepared (P22.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.approve', async (req: NextRequest, { params }, ctx) => {
        const { submissionId } = await params;
        const body = HrVersionBody.parse(await req.json());
        return jsonResponse(await approveSubmission(ctx, submissionId, body));
    }),
);
