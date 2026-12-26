/** One upload in pieces: where it stands and which parts arrived, and stopping it. */
import { NextRequest } from 'next/server';
import { getTenantCtx } from '@/app-layer/context';
import { STAFF_UPLOADS } from '@/app-layer/services/stored-upload-purposes';
import { cancelStoredUpload, getStoredUpload } from '@/app-layer/usecases/stored-uploads';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';

type Params = { params: Promise<{ tenantSlug: string; uploadId: string }> };

export const GET = withApiErrorHandling(async (req: NextRequest, { params: paramsPromise }: Params) => {
    const params = await paramsPromise;
    const ctx = await getTenantCtx(params, req);
    return jsonResponse(await getStoredUpload(ctx, STAFF_UPLOADS, params.uploadId));
});

export const DELETE = withApiErrorHandling(async (req: NextRequest, { params: paramsPromise }: Params) => {
    const params = await paramsPromise;
    const ctx = await getTenantCtx(params, req);
    return jsonResponse(await cancelStoredUpload(ctx, STAFF_UPLOADS, params.uploadId));
});
