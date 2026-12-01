import { NextRequest } from 'next/server';
import { importEvidenceRequests } from '@/app-layer/usecases/audit-evidence-requests';
import { parseJsonBody } from '@/lib/validation/route';
import { ImportEvidenceRequestsSchema } from '@/lib/schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/**
 * Import evidence requests for one audit from parsed CSV rows (#6038, 9c), as
 * drafts or opened, at most 500. Reports what was created, what was skipped as
 * a duplicate title, and each refused row with its reason.
 */
export const POST = withApiErrorHandling(
    requirePermission('audits.fieldwork', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, ImportEvidenceRequestsSchema);
        return jsonResponse(await importEvidenceRequests(ctx, body));
    }),
);
