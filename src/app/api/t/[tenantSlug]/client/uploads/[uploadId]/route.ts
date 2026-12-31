/** One file a Client is sending in pieces: where it stands, and stopping it. Their own only. */
import { NextRequest } from 'next/server';
import { getClientCtx } from '@/app-layer/context';
import { CLIENT_UPLOADS } from '@/app-layer/usecases/client-evidence-requests';
import { cancelStoredUpload, getStoredUpload } from '@/app-layer/usecases/stored-uploads';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';

type Params = { params: Promise<{ tenantSlug: string; uploadId: string }> };

export const GET = withApiErrorHandling(async (req: NextRequest, { params: paramsPromise }: Params) => {
    const params = await paramsPromise;
    const ctx = await getClientCtx(params, req);
    return jsonResponse(await getStoredUpload(ctx, CLIENT_UPLOADS, params.uploadId));
});

export const DELETE = withApiErrorHandling(async (req: NextRequest, { params: paramsPromise }: Params) => {
    const params = await paramsPromise;
    const ctx = await getClientCtx(params, req);
    return jsonResponse(await cancelStoredUpload(ctx, CLIENT_UPLOADS, params.uploadId));
});
