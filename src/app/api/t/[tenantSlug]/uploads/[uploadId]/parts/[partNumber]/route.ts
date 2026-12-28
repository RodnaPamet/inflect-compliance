/**
 * One part of a file, sent through the API because the files are on a local
 * disk. With a bucket the part goes to the bucket, and this refuses it.
 */
import { NextRequest } from 'next/server';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { getTenantCtx } from '@/app-layer/context';
import { STAFF_UPLOADS } from '@/app-layer/services/stored-upload-purposes';
import { receiveUploadPart } from '@/app-layer/usecases/stored-uploads';
import { withApiErrorHandling } from '@/lib/errors/api';
import { UPLOAD_PARTS_LIMIT } from '@/lib/security/rate-limit-middleware';

export const PUT = withApiErrorHandling(
    async (req: NextRequest, { params: paramsPromise }: { params: Promise<{ tenantSlug: string; uploadId: string; partNumber: string }> }) => {
        const params = await paramsPromise;
        const ctx = await getTenantCtx(params, req);
        const body = req.body ? Readable.fromWeb(req.body as ReadableStream) : Readable.from([]);
        await receiveUploadPart(ctx, STAFF_UPLOADS, params.uploadId, Number(params.partNumber), body);
        return new Response(null, { status: 204 });
    },
    { rateLimit: { config: UPLOAD_PARTS_LIMIT, scope: 'upload-parts' } },
);
