/**
 * Read a file of an external NIS2 assessment again after its read failed or
 * could not reach the file (#6287). `admin.manage`.
 */
import { NextRequest } from 'next/server';
import { rereadNis2ExternalAssessmentFile } from '@/app-layer/usecases/nis2-external-assessment';
import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; assessmentId: string; fileId: string }>(
        'admin.manage',
        async (_req: NextRequest, { params }, ctx) =>
            jsonResponse(await rereadNis2ExternalAssessmentFile(ctx, params.assessmentId, params.fileId)),
    ),
);
