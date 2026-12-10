/**
 * One external NIS2 assessment with its files (#6287). `audits.view`.
 */
import { NextRequest } from 'next/server';
import { getNis2ExternalAssessment } from '@/app-layer/usecases/nis2-external-assessment';
import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; assessmentId: string }>(
        'audits.view',
        async (_req: NextRequest, { params }, ctx) =>
            jsonResponse(await getNis2ExternalAssessment(ctx, params.assessmentId)),
    ),
);
