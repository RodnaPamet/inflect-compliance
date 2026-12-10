/**
 * Remove one file from an external NIS2 assessment (#6287). `admin.manage`.
 * The file's passages go with it; the stored file is kept (uploads dedupe by
 * hash, so the same bytes may back evidence).
 */
import { NextRequest } from 'next/server';
import { removeNis2ExternalAssessmentFile } from '@/app-layer/usecases/nis2-external-assessment';
import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; assessmentId: string; fileId: string }>(
        'admin.manage',
        async (_req: NextRequest, { params }, ctx) =>
            jsonResponse(await removeNis2ExternalAssessmentFile(ctx, params.assessmentId, params.fileId)),
    ),
);
