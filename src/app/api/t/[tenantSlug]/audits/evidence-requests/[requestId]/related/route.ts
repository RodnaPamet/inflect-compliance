import { NextRequest } from 'next/server';
import { linkRelatedRequest, listRelatedRequests } from '@/app-layer/usecases/evidence-request-relations';
import { parseJsonBody } from '@/lib/validation/route';
import { EvidenceRequestRelationSchema } from '@/lib/schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; requestId: string };

/** The requests related to this one that the caller may see (Infleqt Audit 4Uo). Firm only. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.view', async (_req: NextRequest, { params }, ctx) => {
        const { requestId } = await params;
        return jsonResponse(await listRelatedRequests(ctx, requestId));
    }),
);

/** Relate another request of this workspace to this one; a pair already related is returned as it is. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { requestId } = await params;
        const body = await parseJsonBody(req, EvidenceRequestRelationSchema);
        return jsonResponse(await linkRelatedRequest(ctx, requestId, body.requestId), { status: 201 });
    }),
);
