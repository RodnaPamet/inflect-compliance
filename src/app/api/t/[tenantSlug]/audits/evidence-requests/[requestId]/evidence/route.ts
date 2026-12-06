import { NextRequest } from 'next/server';
import { linkEvidenceToRequest } from '@/app-layer/usecases/audit-evidence-requests';
import { parseJsonBody } from '@/lib/validation/route';
import { LinkEvidenceToRequestSchema } from '@/lib/schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; requestId: string };

/** A requestee links evidence to an open or returned request (#6038). The evidence row is not changed. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('evidence.upload', async (req: NextRequest, { params }, ctx) => {
        const { requestId } = await params;
        const body = await parseJsonBody(req, LinkEvidenceToRequestSchema);
        return jsonResponse(await linkEvidenceToRequest(ctx, requestId, body.evidenceId));
    }),
);
