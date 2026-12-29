/**
 * GET /api/t/[tenantSlug]/assistant/export — the caller's own saved chats whole,
 * a few turns at a time, for the copy their page makes. Each person's own: an
 * API key and an agent are refused.
 */
import { NextRequest } from 'next/server';
import { z } from 'zod';

import { getTenantCtx } from '@/app-layer/context';
import { exportMyChats } from '@/app-layer/usecases/assistant-chats';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';

type Params = { tenantSlug: string };

const Query = z.object({ after: z.string().max(100).optional() });

export const GET = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const ctx = await getTenantCtx(await params, req);
    const { after } = Query.parse(Object.fromEntries(req.nextUrl.searchParams));
    return jsonResponse(await exportMyChats(ctx, after));
});
