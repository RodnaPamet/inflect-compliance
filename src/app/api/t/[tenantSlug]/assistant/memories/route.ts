/**
 * GET / POST / DELETE /api/t/[tenantSlug]/assistant/memories — what the
 * assistant remembers about the caller: all of it, more of it, and none of it.
 * Each person's own: an API key and an agent are refused.
 */
import { NextRequest } from 'next/server';
import { z } from 'zod';

import { getTenantCtx } from '@/app-layer/context';
import { addMyMemories, deleteAllMyMemories, listMyMemories } from '@/app-layer/usecases/assistant-memory';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string };

/** Longer than a memory may be, so that the answer can say which line is too long. */
const Body = z.object({ facts: z.array(z.string().max(2_000)).min(1).max(100), preview: z.boolean().default(false) }).strict();

export const GET = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) =>
    jsonResponse(await listMyMemories(await getTenantCtx(await params, req))),
);

export const POST = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const ctx = await getTenantCtx(await params, req);
    const { facts, preview } = await parseJsonBody(req, Body);
    return jsonResponse(await addMyMemories(ctx, facts, { preview }));
});

export const DELETE = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) =>
    jsonResponse(await deleteAllMyMemories(await getTenantCtx(await params, req))),
);
