import { NextRequest } from 'next/server';
import { replaceInEvidenceRequests } from '@/app-layer/usecases/audit-evidence-requests';
import { parseJsonBody } from '@/lib/validation/route';
import { EvidenceRequestReplaceSchema } from '@/lib/schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/**
 * Find and replace (Infleqt Audit 4Up): apply a previewed replacement to the
 * requests named, at most 500. Reports what changed and what was skipped, with
 * the reason. Refused outside the audit edition.
 */
export const POST = withApiErrorHandling(
    requirePermission('audits.fieldwork', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, EvidenceRequestReplaceSchema);
        return jsonResponse(await replaceInEvidenceRequests(ctx, body));
    }),
);
