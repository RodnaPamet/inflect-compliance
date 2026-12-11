import { NextRequest } from 'next/server';
import { copyEvidenceRequestsForward } from '@/app-layer/usecases/audit-evidence-requests';
import { parseJsonBody } from '@/lib/validation/route';
import { CopyEvidenceRequestsForwardSchema } from '@/lib/schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/**
 * Year-on-year (Infleqt Audit 1d): copy chosen requests of a prior audit into
 * another audit of the workspace as drafts, at most 500. Reports what was
 * created, what was skipped as a duplicate title, and each copy that left out
 * a person or a control. Refused outside the audit edition.
 */
export const POST = withApiErrorHandling(
    requirePermission('audits.fieldwork', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CopyEvidenceRequestsForwardSchema);
        return jsonResponse(await copyEvidenceRequestsForward(ctx, body));
    }),
);
