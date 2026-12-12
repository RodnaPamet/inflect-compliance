/**
 * DELETE /api/t/[tenantSlug]/client/requests/[requestId]/items/[itemId] — the
 * person who added an item removes it while the request is Open or Returned
 * (Infleqt Audit 3b; owner decision 64). A removed upload is deleted.
 */
import { NextRequest } from 'next/server';
import { getClientCtx } from '@/app-layer/context';
import { removeClientRequestItem } from '@/app-layer/usecases/client-evidence-requests';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; requestId: string; itemId: string };

export const DELETE = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const p = await params;
    const ctx = await getClientCtx(p, req);
    await removeClientRequestItem(ctx, p.requestId, p.itemId);
    return jsonResponse({ removed: true });
});
