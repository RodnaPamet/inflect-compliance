/**
 * GET / PUT / DELETE /api/t/[tenantSlug]/assistant/profile — the caller's own standing
 * instructions to the assistant, whether their chats with it are saved,
 * and whether it remembers what they say about themselves.
 * DELETE takes away all it has of them: instructions, memories and chats. Each person's own: there is no id to name
 * somebody else by, and an API key and an agent are refused.
 */
import { NextRequest } from 'next/server';
import { z } from 'zod';

import { getTenantCtx } from '@/app-layer/context';
import { ASSISTANT_INSTRUCTIONS_MAX_CHARS } from '@/app-layer/ai/assistant/limits';
import { deleteMyAssistantData, getMyAssistant, setMyInstructions, setMySwitch } from '@/app-layer/usecases/assistant-profile';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string };

const Body = z.union([
    z.object({ instructions: z.string().max(ASSISTANT_INSTRUCTIONS_MAX_CHARS) }).strict(),
    z.object({ savesChats: z.boolean() }).strict(),
    z.object({ usesMemory: z.boolean() }).strict(),
]);

export const GET = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) =>
    jsonResponse(await getMyAssistant(await getTenantCtx(await params, req))),
);

export const PUT = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const ctx = await getTenantCtx(await params, req);
    const body = await parseJsonBody(req, Body);
    return jsonResponse('instructions' in body ? await setMyInstructions(ctx, body.instructions) : await setMySwitch(ctx, body));
});

export const DELETE = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) =>
    jsonResponse(await deleteMyAssistantData(await getTenantCtx(await params, req))),
);
