/** One template file being sent in pieces: where it stands, and stopping it. The caller's own only. */
import { NextRequest } from 'next/server';
import { REQUEST_TEMPLATE_UPLOADS } from '@/app-layer/usecases/evidence-request-templates';
import { cancelStoredUpload, getStoredUpload } from '@/app-layer/usecases/stored-uploads';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

type Params = { tenantSlug: string; uploadId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.view', async (_req: NextRequest, { params }, ctx) =>
        jsonResponse(await getStoredUpload(ctx, REQUEST_TEMPLATE_UPLOADS, (await params).uploadId)),
    ),
);

// Whoever may no longer attach a file may still stop one of their own.
export const DELETE = withApiErrorHandling(
    requirePermission<Params>('audits.view', async (_req: NextRequest, { params }, ctx) =>
        jsonResponse(await cancelStoredUpload(ctx, REQUEST_TEMPLATE_UPLOADS, (await params).uploadId)),
    ),
);
