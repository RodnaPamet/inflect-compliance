/**
 * POST /api/t/[tenantSlug]/client/requests/[requestId]/recall — take a
 * submitted, undecided request back to Open (Infleqt Audit 3b; owner decision
 * 63). The auditors are told.
 */
import { NextRequest } from 'next/server';
import { getClientCtx } from '@/app-layer/context';
import { recallClientEvidenceRequest } from '@/app-layer/usecases/client-evidence-requests';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; requestId: string };

export const POST = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const p = await params;
    const ctx = await getClientCtx(p, req);
    return jsonResponse(await recallClientEvidenceRequest(ctx, p.requestId));
});
