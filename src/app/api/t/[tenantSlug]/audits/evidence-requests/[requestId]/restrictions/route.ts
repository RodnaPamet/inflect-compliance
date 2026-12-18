import { NextRequest } from 'next/server';
import { setEvidenceRequestRestrictions } from '@/app-layer/usecases/audit-evidence-requests';
import { parseJsonBody } from '@/lib/validation/route';
import { SetEvidenceRequestRestrictionsSchema } from '@/lib/schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; requestId: string };

/**
 * A request's restrictions on the client (Infleqt Audit 4Ul): whoever may edit
 * it sets them, at any status before it is accepted, in an audit firm's client
 * workspace only. The usecase asks the request's own rule.
 */
export const PUT = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { requestId } = await params;
        const body = await parseJsonBody(req, SetEvidenceRequestRestrictionsSchema);
        return jsonResponse(await setEvidenceRequestRestrictions(ctx, requestId, body));
    }),
);
