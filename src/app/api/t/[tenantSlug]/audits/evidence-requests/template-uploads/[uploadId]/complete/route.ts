/** Every part of a template file has been sent: seal it and have it recorded. Safe to repeat. */
import { NextRequest } from 'next/server';
import { REQUEST_TEMPLATE_UPLOADS } from '@/app-layer/usecases/evidence-request-templates';
import { completeStoredUpload } from '@/app-layer/usecases/stored-uploads';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

type Params = { tenantSlug: string; uploadId: string };

export const POST = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (_req: NextRequest, { params }, ctx) =>
        jsonResponse(await completeStoredUpload(ctx, REQUEST_TEMPLATE_UPLOADS, (await params).uploadId)),
    ),
);
