/**
 * GET / DELETE /api/t/[tenantSlug]/assistant/chats — the caller's own saved
 * chats with the assistant: one page of them, or those with `q` in them, and
 * all of them gone. Each person's own: an API key and an agent are refused.
 */
import { NextRequest } from 'next/server';
import { z } from 'zod';

import { getTenantCtx } from '@/app-layer/context';
import { deleteAllMyChats, listMyChats } from '@/app-layer/usecases/assistant-chats';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';

type Params = { tenantSlug: string };

const Query = z.object({ q: z.string().max(200).optional(), after: z.string().max(100).optional() });

export const GET = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const ctx = await getTenantCtx(await params, req);
    const { q, after } = Query.parse(Object.fromEntries(req.nextUrl.searchParams));
    return jsonResponse(await listMyChats(ctx, { query: q, after }));
});

export const DELETE = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) =>
    jsonResponse(await deleteAllMyChats(await getTenantCtx(await params, req))),
);
