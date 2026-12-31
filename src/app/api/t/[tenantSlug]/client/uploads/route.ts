/**
 * GET  /api/t/[tenantSlug]/client/uploads — the Client's own unfinished files.
 * POST /api/t/[tenantSlug]/client/uploads — start sending a file of any size
 * to an evidence request asked of them (Infleqt Audit 5). Held to what the
 * ordinary upload is held to, at every step (`CLIENT_UPLOADS`).
 */
import { NextRequest } from 'next/server';
import { getClientCtx } from '@/app-layer/context';
import { StartClientUploadSchema } from '@/app-layer/schemas/stored-upload.schemas';
import { CLIENT_UPLOADS } from '@/app-layer/usecases/client-evidence-requests';
import { listStoredUploads, startStoredUpload } from '@/app-layer/usecases/stored-uploads';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';

type Params = { params: Promise<{ tenantSlug: string }> };

export const GET = withApiErrorHandling(async (req: NextRequest, { params }: Params) => {
    const ctx = await getClientCtx(await params, req);
    return jsonResponse({ uploads: await listStoredUploads(ctx, CLIENT_UPLOADS) });
});

export const POST = withApiErrorHandling(async (req: NextRequest, { params }: Params) => {
    const ctx = await getClientCtx(await params, req);
    const input = StartClientUploadSchema.parse(await req.json());
    return jsonResponse(await startStoredUpload(ctx, CLIENT_UPLOADS, input), { status: 201 });
});
