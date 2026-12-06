import { NextRequest } from 'next/server';
import { transitionEvidenceRequest } from '@/app-layer/usecases/audit-evidence-requests';
import { parseJsonBody } from '@/lib/validation/route';
import { EvidenceRequestTransitionSchema } from '@/lib/schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; requestId: string };

/**
 * Move an evidence request (#6038). A requestee submits; a requester accepts,
 * returns, reopens or cancels. The route admits either side's key; the use
 * case asks which side the caller is on for this request.
 */
export const POST = withApiErrorHandling(
    requirePermission<Params>(
        { keys: ['audits.fieldwork', 'evidence.upload'], mode: 'any' },
        async (req: NextRequest, { params }, ctx) => {
            const { requestId } = await params;
            const body = await parseJsonBody(req, EvidenceRequestTransitionSchema);
            return jsonResponse(await transitionEvidenceRequest(ctx, requestId, body));
        },
    ),
);
