import { NextRequest } from 'next/server';
import { setEvidenceRequestRelease } from '@/app-layer/usecases/audit-evidence-requests';
import { parseJsonBody } from '@/lib/validation/route';
import { SetEvidenceRequestReleaseSchema } from '@/lib/schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/**
 * Schedule, or with `release: null` clear, the release of drafts of one audit
 * (Infleqt Audit 4Uj, #6453), all or none. A scheduled draft opens by itself on
 * its day, as the caller. Scheduling needs the caller to be able to open each
 * draft now; clearing, to be able to edit it.
 */
export const POST = withApiErrorHandling(
    requirePermission('audits.fieldwork', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, SetEvidenceRequestReleaseSchema);
        return jsonResponse(await setEvidenceRequestRelease(ctx, body));
    }),
);
