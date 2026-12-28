/** Addresses for up to eight parts of a template file. */
import { NextRequest } from 'next/server';
import { StoredUploadPartsSchema } from '@/app-layer/schemas/stored-upload.schemas';
import { REQUEST_TEMPLATE_UPLOADS } from '@/app-layer/usecases/evidence-request-templates';
import { addressUploadParts } from '@/app-layer/usecases/stored-uploads';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { UPLOAD_PARTS_LIMIT } from '@/lib/security/rate-limit-middleware';

type Params = { tenantSlug: string; uploadId: string };

export const POST = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { partNumbers } = StoredUploadPartsSchema.parse(await req.json());
        return jsonResponse({ parts: await addressUploadParts(ctx, REQUEST_TEMPLATE_UPLOADS, (await params).uploadId, partNumbers) });
    }),
    { rateLimit: { config: UPLOAD_PARTS_LIMIT, scope: 'upload-part-addresses' } },
);
