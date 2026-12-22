import { NextRequest } from 'next/server';
import { previewEvidenceRequestReplace } from '@/app-layer/usecases/audit-evidence-requests';
import { parseJsonBody } from '@/lib/validation/route';
import { EvidenceRequestReplacePreviewSchema } from '@/lib/schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/**
 * Find and replace (Infleqt Audit 4Up): what replacing a text in one audit's
 * request titles and descriptions would change. A POST so the text found stays
 * out of the address and the logs; it changes nothing. Refused outside the
 * audit edition.
 */
export const POST = withApiErrorHandling(
    requirePermission('audits.fieldwork', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, EvidenceRequestReplacePreviewSchema);
        return jsonResponse(await previewEvidenceRequestReplace(ctx, body));
    }),
);
