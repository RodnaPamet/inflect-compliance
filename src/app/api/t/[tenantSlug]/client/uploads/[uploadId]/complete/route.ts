/** Every part of a Client's file has been sent: seal it and have it recorded. Safe to repeat. */
import { NextRequest } from 'next/server';
import { getClientCtx } from '@/app-layer/context';
import { CLIENT_UPLOADS } from '@/app-layer/usecases/client-evidence-requests';
import { completeStoredUpload } from '@/app-layer/usecases/stored-uploads';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';

export const POST = withApiErrorHandling(async (req: NextRequest, { params: paramsPromise }: { params: Promise<{ tenantSlug: string; uploadId: string }> }) => {
    const params = await paramsPromise;
    const ctx = await getClientCtx(params, req);
    return jsonResponse(await completeStoredUpload(ctx, CLIENT_UPLOADS, params.uploadId));
});
