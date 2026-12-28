/**
 * GET  /api/t/[tenantSlug]/audits/evidence-requests/template-uploads — the
 * caller's own template files still being sent.
 * POST — start sending a template file of any size to a request the caller may
 * edit (Infleqt Audit 5). Held to what attaching a small one is held to, at
 * every step (`REQUEST_TEMPLATE_UPLOADS`).
 */
import { NextRequest } from 'next/server';
import { StartRequestTemplateUploadSchema } from '@/app-layer/schemas/stored-upload.schemas';
import { REQUEST_TEMPLATE_UPLOADS } from '@/app-layer/usecases/evidence-request-templates';
import { listStoredUploads, startStoredUpload } from '@/app-layer/usecases/stored-uploads';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

type Params = { tenantSlug: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.view', async (_req: NextRequest, _route, ctx) =>
        jsonResponse({ uploads: await listStoredUploads(ctx, REQUEST_TEMPLATE_UPLOADS) }),
    ),
);

export const POST = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, _route, ctx) => {
        const input = StartRequestTemplateUploadSchema.parse(await req.json());
        return jsonResponse(await startStoredUpload(ctx, REQUEST_TEMPLATE_UPLOADS, input), { status: 201 });
    }),
);
