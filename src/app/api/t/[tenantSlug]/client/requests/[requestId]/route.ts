/**
 * GET /api/t/[tenantSlug]/client/requests/[requestId] — one request, with what
 * the company provided on it and what this Client may do (Infleqt Audit 3b).
 * A request the Client does not see reads as missing.
 */
import { NextRequest } from 'next/server';
import { getClientCtx } from '@/app-layer/context';
import { getClientEvidenceRequest } from '@/app-layer/usecases/client-evidence-requests';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; requestId: string };

export const GET = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const p = await params;
    const ctx = await getClientCtx(p, req);
    return jsonResponse(await getClientEvidenceRequest(ctx, p.requestId));
});
