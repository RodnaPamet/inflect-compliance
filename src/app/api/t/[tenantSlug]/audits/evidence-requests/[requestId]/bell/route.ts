import { NextRequest } from 'next/server';
import { getEvidenceRequestBell, setEvidenceRequestBell } from '@/app-layer/usecases/evidence-request-bells';
import { parseJsonBody } from '@/lib/validation/route';
import { EvidenceRequestBellSchema } from '@/lib/schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; requestId: string };

/** The caller's own bell for a request (Infleqt Audit 4Uk). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.view', async (_req: NextRequest, { params }, ctx) => {
        const { requestId } = await params;
        return jsonResponse(await getEvidenceRequestBell(ctx, requestId));
    }),
);

/** Set it: ON (every step and comment), OFF (nothing) or DEFAULT (the usual rules). */
export const PUT = withApiErrorHandling(
    requirePermission<Params>('audits.view', async (req: NextRequest, { params }, ctx) => {
        const { requestId } = await params;
        const body = await parseJsonBody(req, EvidenceRequestBellSchema);
        return jsonResponse(await setEvidenceRequestBell(ctx, requestId, body.state));
    }),
);
