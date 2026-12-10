/**
 * External (evidence-based) NIS2 gap assessments (#6287).
 *
 *   GET  — the assessments, newest first. `audits.view`.
 *   POST — open one. `admin.manage` (OWNER, ADMIN); the usecase asks the Admin
 *          tier again. A denial writes a hash-chained `AUTHZ_DENIED` row.
 */
import { NextRequest } from 'next/server';
import {
    createNis2ExternalAssessment,
    CreateNis2ExternalAssessmentSchema,
    listNis2ExternalAssessments,
} from '@/app-layer/usecases/nis2-external-assessment';
import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('audits.view', async (_req: NextRequest, _route, ctx) =>
        jsonResponse(await listNis2ExternalAssessments(ctx)),
    ),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('admin.manage', async (req: NextRequest, _route, ctx) => {
        const body = CreateNis2ExternalAssessmentSchema.parse(await req.json().catch(() => ({})));
        return jsonResponse(await createNis2ExternalAssessment(ctx, body), { status: 201 });
    }),
);
