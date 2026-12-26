/**
 * GET  /api/t/[tenantSlug]/audits/evidence-requests/[requestId]/templates
 * POST /api/t/[tenantSlug]/audits/evidence-requests/[requestId]/templates
 *
 * Template files the firm attaches for the client to download (Infleqt Audit
 * 4Uf, #6449). Read by anybody who sees the request on the firm's side; added
 * by whoever may edit it (the usecase asks). Multipart: one `file`.
 */
import { NextRequest } from 'next/server';
import { addRequestTemplate, listRequestTemplates } from '@/app-layer/usecases/evidence-request-templates';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { badRequest } from '@/lib/errors/types';
import { readUploadForm } from '@/lib/http/read-upload-form';

type Params = { tenantSlug: string; requestId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.view', async (_req: NextRequest, { params }, ctx) => {
        const { requestId } = await params;
        return jsonResponse({ templates: await listRequestTemplates(ctx, requestId) });
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { requestId } = await params;
        const form = await readUploadForm(req);
        const file = form.get('file');
        if (!file || !(file instanceof File)) throw badRequest('Choose a file to attach.', { reason: 'FILE_REQUIRED' });
        return jsonResponse(await addRequestTemplate(ctx, requestId, file), { status: 201 });
    }),
);
