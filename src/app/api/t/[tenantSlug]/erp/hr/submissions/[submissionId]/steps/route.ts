import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { stepSubmission } from '@/app-layer/usecases/erp/hr/submissions';
import { HrSubmissionStepBody } from '@/app-layer/schemas/erp/hr-events.schemas';

type Params = { tenantSlug: string; submissionId: string };

/** Take one step on a register record, filed by a person at the portal (P22.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { submissionId } = await params;
        const body = HrSubmissionStepBody.parse(await req.json());
        return jsonResponse(await stepSubmission(ctx, submissionId, body));
    }),
);
