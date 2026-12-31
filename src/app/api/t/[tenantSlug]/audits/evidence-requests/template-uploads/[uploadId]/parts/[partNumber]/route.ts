/**
 * One part of a template file, sent through the API because the files are on a
 * local disk. With a bucket the part goes to the bucket, and this refuses it.
 */
import { NextRequest } from 'next/server';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { REQUEST_TEMPLATE_UPLOADS } from '@/app-layer/usecases/evidence-request-templates';
import { receiveUploadPart } from '@/app-layer/usecases/stored-uploads';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { UPLOAD_PARTS_LIMIT } from '@/lib/security/rate-limit-middleware';

type Params = { tenantSlug: string; uploadId: string; partNumber: string };

export const PUT = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { uploadId, partNumber } = await params;
        const body = req.body ? Readable.fromWeb(req.body as ReadableStream) : Readable.from([]);
        await receiveUploadPart(ctx, REQUEST_TEMPLATE_UPLOADS, uploadId, Number(partNumber), body);
        return new Response(null, { status: 204 });
    }),
    { rateLimit: { config: UPLOAD_PARTS_LIMIT, scope: 'upload-parts' } },
);
