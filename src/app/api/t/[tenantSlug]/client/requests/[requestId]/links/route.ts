/**
 * POST /api/t/[tenantSlug]/client/requests/[requestId]/links — a Client adds a
 * web link to a request asked of it (Infleqt Audit 3b; owner decision 61).
 */
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { getClientCtx } from '@/app-layer/context';
import { addClientRequestLink } from '@/app-layer/usecases/client-evidence-requests';
import { parseJsonBody } from '@/lib/validation/route';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; requestId: string };

const LinkSchema = z.object({
    url: z.string().min(1).max(4096),
    title: z.string().max(500).optional().nullable(),
    // Infleqt Audit 4Um: what the link is; the usecase holds it to 500 characters.
    description: z.string().max(2000).optional().nullable(),
}).strict();

export const POST = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const p = await params;
    const ctx = await getClientCtx(p, req);
    const body = await parseJsonBody(req, LinkSchema);
    return jsonResponse(await addClientRequestLink(ctx, p.requestId, body), { status: 201 });
});
