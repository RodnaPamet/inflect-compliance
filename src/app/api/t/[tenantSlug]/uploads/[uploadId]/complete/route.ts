/** Every part has been sent: seal the upload and have it recorded. Safe to repeat. */
import { NextRequest } from 'next/server';
import { getTenantCtx } from '@/app-layer/context';
import { STAFF_UPLOADS } from '@/app-layer/services/stored-upload-purposes';
import { completeStoredUpload } from '@/app-layer/usecases/stored-uploads';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';

export const POST = withApiErrorHandling(async (req: NextRequest, { params: paramsPromise }: { params: Promise<{ tenantSlug: string; uploadId: string }> }) => {
    const params = await paramsPromise;
    const ctx = await getTenantCtx(params, req);
    return jsonResponse(await completeStoredUpload(ctx, STAFF_UPLOADS, params.uploadId));
});
