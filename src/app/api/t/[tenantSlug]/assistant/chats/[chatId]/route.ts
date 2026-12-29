/** GET / DELETE /api/t/[tenantSlug]/assistant/chats/[chatId] — one saved chat of the caller's own. */
import { NextRequest } from 'next/server';

import { getTenantCtx } from '@/app-layer/context';
import { deleteMyChat, openMyChat } from '@/app-layer/usecases/assistant-chats';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';

type Params = { tenantSlug: string; chatId: string };

export const GET = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const { tenantSlug, chatId } = await params;
    return jsonResponse(await openMyChat(await getTenantCtx({ tenantSlug }, req), chatId));
});

export const DELETE = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const { tenantSlug, chatId } = await params;
    return jsonResponse(await deleteMyChat(await getTenantCtx({ tenantSlug }, req), chatId));
});
