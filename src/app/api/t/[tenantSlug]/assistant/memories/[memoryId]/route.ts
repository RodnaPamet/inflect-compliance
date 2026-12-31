/** PATCH / DELETE /api/t/[tenantSlug]/assistant/memories/[memoryId] — one thing the assistant remembers about the caller. */
import { NextRequest } from 'next/server';
import { z } from 'zod';

import { getTenantCtx } from '@/app-layer/context';
import { deleteMyMemory, editMyMemory } from '@/app-layer/usecases/assistant-memory';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; memoryId: string };

const Body = z.object({ text: z.string().max(2_000) }).strict();

export const PATCH = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const { tenantSlug, memoryId } = await params;
    const ctx = await getTenantCtx({ tenantSlug }, req);
    return jsonResponse(await editMyMemory(ctx, memoryId, (await parseJsonBody(req, Body)).text));
});

export const DELETE = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const { tenantSlug, memoryId } = await params;
    return jsonResponse(await deleteMyMemory(await getTenantCtx({ tenantSlug }, req), memoryId));
});
