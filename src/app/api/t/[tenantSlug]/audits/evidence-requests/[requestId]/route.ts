import { NextRequest } from 'next/server';
import { getEvidenceRequest, updateEvidenceRequest } from '@/app-layer/usecases/audit-evidence-requests';
import { parseJsonBody } from '@/lib/validation/route';
import { UpdateEvidenceRequestSchema } from '@/lib/schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; requestId: string };

/** One evidence request (#6038). A draft reads as missing to someone not doing fieldwork. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.view', async (_req: NextRequest, { params }, ctx) => {
        const { requestId } = await params;
        return jsonResponse(await getEvidenceRequest(ctx, requestId));
    }),
);

/** A requester changes a draft, open or returned request. */
export const PATCH = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { requestId } = await params;
        const body = await parseJsonBody(req, UpdateEvidenceRequestSchema);
        return jsonResponse(await updateEvidenceRequest(ctx, requestId, body));
    }),
);
