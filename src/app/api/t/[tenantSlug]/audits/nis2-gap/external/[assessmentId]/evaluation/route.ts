/**
 * The evaluation of an external NIS2 assessment (#6288).
 *
 * GET: the latest run and its drafted verdict per gap question. `audits.view`.
 * POST: start a run. `admin.manage`; the usecase asks the Admin tier again,
 * then the AI feature gate, the AI quota, residency, the business-data
 * acknowledgement and that a readable file exists, each refused by name.
 */
import { NextRequest } from 'next/server';
import {
    getNis2ExternalEvaluation,
    startNis2ExternalEvaluation,
} from '@/app-layer/usecases/nis2-external-evaluation';
import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; assessmentId: string }>(
        'audits.view',
        async (_req: NextRequest, { params }, ctx) =>
            jsonResponse(await getNis2ExternalEvaluation(ctx, params.assessmentId)),
    ),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; assessmentId: string }>(
        'admin.manage',
        async (_req: NextRequest, { params }, ctx) =>
            jsonResponse(await startNis2ExternalEvaluation(ctx, params.assessmentId), { status: 202 }),
    ),
);
