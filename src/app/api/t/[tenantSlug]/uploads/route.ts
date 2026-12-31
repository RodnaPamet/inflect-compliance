/**
 * Uploads in pieces (`usecases/stored-uploads.ts`): start one, and list the
 * caller's own unfinished ones. What a purpose asks of the caller is asked in
 * the usecase, because it depends on the purpose.
 */
import { NextRequest } from 'next/server';
import { getTenantCtx } from '@/app-layer/context';
import { StartStoredUploadSchema } from '@/app-layer/schemas/stored-upload.schemas';
import { STAFF_UPLOADS } from '@/app-layer/services/stored-upload-purposes';
import { listStoredUploads, startStoredUpload } from '@/app-layer/usecases/stored-uploads';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';

type Params = { params: Promise<{ tenantSlug: string }> };

export const GET = withApiErrorHandling(async (req: NextRequest, { params }: Params) => {
    const ctx = await getTenantCtx(await params, req);
    return jsonResponse({ uploads: await listStoredUploads(ctx, STAFF_UPLOADS) });
});

export const POST = withApiErrorHandling(async (req: NextRequest, { params }: Params) => {
    const ctx = await getTenantCtx(await params, req);
    const input = StartStoredUploadSchema.parse(await req.json());
    return jsonResponse(await startStoredUpload(ctx, STAFF_UPLOADS, input), { status: 201 });
});
