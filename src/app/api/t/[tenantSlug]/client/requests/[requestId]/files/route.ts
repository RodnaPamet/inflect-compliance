/**
 * POST /api/t/[tenantSlug]/client/requests/[requestId]/files — a Client
 * uploads one file to a request asked of it (Infleqt Audit 3b; owner decision
 * 62: held on the request alone). Multipart: `file`, optional `title`.
 */
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { getClientCtx } from '@/app-layer/context';
import { uploadClientRequestFile } from '@/app-layer/usecases/client-evidence-requests';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { badRequest } from '@/lib/errors/types';

type Params = { tenantSlug: string; requestId: string };

const MetadataSchema = z.object({ title: z.string().max(500).optional() });

export const POST = withApiErrorHandling(async (req: NextRequest, { params }: { params: Promise<Params> }) => {
    const p = await params;
    const ctx = await getClientCtx(p, req);
    const form = await req.formData();
    const file = form.get('file');
    if (!file || !(file instanceof File)) throw badRequest('Choose a file to upload.', { reason: 'FILE_REQUIRED' });
    const rawTitle = form.get('title');
    const meta = MetadataSchema.parse({ title: typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle : undefined });
    return jsonResponse(await uploadClientRequestFile(ctx, p.requestId, file, meta), { status: 201 });
});
