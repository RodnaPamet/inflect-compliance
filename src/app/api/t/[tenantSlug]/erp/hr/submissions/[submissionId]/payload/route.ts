import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { readSubmissionPayload } from '@/app-layer/usecases/erp/hr/submissions';

type Params = { tenantSlug: string; submissionId: string };

/** The prepared record itself; the usecase also asks the payroll key (P22.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { submissionId } = await params;
        return jsonResponse(await readSubmissionPayload(ctx, submissionId));
    }),
);
