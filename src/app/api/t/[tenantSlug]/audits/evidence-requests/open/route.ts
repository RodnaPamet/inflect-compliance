import { NextRequest } from 'next/server';
import { openEvidenceRequests } from '@/app-layer/usecases/audit-evidence-requests';
import { parseJsonBody } from '@/lib/validation/route';
import { OpenEvidenceRequestsSchema } from '@/lib/schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/**
 * Open one or many draft evidence requests of one audit (#6038), all or none.
 * The caller must be a requester on each. With `notifyByEmail`, each
 * requestee gets one email listing what this act opened for them.
 */
export const POST = withApiErrorHandling(
    requirePermission('audits.fieldwork', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, OpenEvidenceRequestsSchema);
        return jsonResponse(await openEvidenceRequests(ctx, body));
    }),
);
