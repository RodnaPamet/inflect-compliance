/**
 * GET / PUT /api/t/[tenantSlug]/notifications/request-status-bells — the
 * caller's own switch for evidence-request status bells (Infleqt Audit 3c,
 * #6238; owner decision 69). Audit edition workspaces only; off by default.
 */
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { getTenantCtx } from '@/app-layer/context';
import { getRequestStatusBells, setRequestStatusBells } from '@/app-layer/usecases/request-status-bells';
import { parseJsonBody } from '@/lib/validation/route';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string };

const SwitchSchema = z.object({ on: z.boolean() }).strict();

export const GET = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const ctx = await getTenantCtx(await params, req);
    return jsonResponse(await getRequestStatusBells(ctx));
});

export const PUT = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const ctx = await getTenantCtx(await params, req);
    const body = await parseJsonBody(req, SwitchSchema);
    return jsonResponse(await setRequestStatusBells(ctx, body.on));
});
