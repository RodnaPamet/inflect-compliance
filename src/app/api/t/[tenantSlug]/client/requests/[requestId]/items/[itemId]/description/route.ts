/**
 * POST /api/t/[tenantSlug]/client/requests/[requestId]/items/[itemId]/description
 * — the person who added an item changes what it says it is, while the item
 * could still be removed (Infleqt Audit 4Um; owner decision 153). An empty
 * description clears it.
 */
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { getClientCtx } from '@/app-layer/context';
import { describeClientRequestItem } from '@/app-layer/usecases/client-evidence-requests';
import { parseJsonBody } from '@/lib/validation/route';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; requestId: string; itemId: string };

const DescriptionSchema = z.object({
    description: z.string().max(2000).nullable(),
}).strict();

export const POST = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const p = await params;
    const ctx = await getClientCtx(p, req);
    const body = await parseJsonBody(req, DescriptionSchema);
    return jsonResponse(await describeClientRequestItem(ctx, p.requestId, p.itemId, body));
});
