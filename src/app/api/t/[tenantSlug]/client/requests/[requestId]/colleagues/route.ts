/**
 * POST /api/t/[tenantSlug]/client/requests/[requestId]/colleagues — a Client
 * manager adds colleagues to a request (Infleqt Audit 3c, #6238; owner
 * decisions 46, 47, 67). It only adds; nobody on the request is taken off.
 */
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { getClientCtx } from '@/app-layer/context';
import { addClientRequestColleagues } from '@/app-layer/usecases/client-evidence-requests';
import { parseJsonBody } from '@/lib/validation/route';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; requestId: string };

const ColleaguesSchema = z.object({
    userIds: z.array(z.string().min(1).max(64)).min(1).max(5),
}).strict();

export const POST = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const p = await params;
    const ctx = await getClientCtx(p, req);
    const body = await parseJsonBody(req, ColleaguesSchema);
    return jsonResponse(await addClientRequestColleagues(ctx, p.requestId, body));
});
