/** Addresses for up to eight parts of an upload. */
import { NextRequest } from 'next/server';
import { getTenantCtx } from '@/app-layer/context';
import { StoredUploadPartsSchema } from '@/app-layer/schemas/stored-upload.schemas';
import { STAFF_UPLOADS } from '@/app-layer/services/stored-upload-purposes';
import { addressUploadParts } from '@/app-layer/usecases/stored-uploads';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { UPLOAD_PARTS_LIMIT } from '@/lib/security/rate-limit-middleware';

export const POST = withApiErrorHandling(
    async (req: NextRequest, { params: paramsPromise }: { params: Promise<{ tenantSlug: string; uploadId: string }> }) => {
        const params = await paramsPromise;
        const ctx = await getTenantCtx(params, req);
        const { partNumbers } = StoredUploadPartsSchema.parse(await req.json());
        return jsonResponse({ parts: await addressUploadParts(ctx, STAFF_UPLOADS, params.uploadId, partNumbers) });
    },
    { rateLimit: { config: UPLOAD_PARTS_LIMIT, scope: 'upload-part-addresses' } },
);
