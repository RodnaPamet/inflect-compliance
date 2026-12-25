/**
 * Start the correction of a filed status report (Islestone module 7.4b): its next
 * revision, a draft with the same texts and figures (201). The filed one stays as
 * it is; once the correction is filed it says it was replaced. 409
 * `REPORT_NOT_FILED`, `REPORT_REPLACED` or `REPORT_DRAFT_OPEN`, the last two naming
 * the later revision (`reportId`).
 *
 * Key: `pm_projects.edit`; the usecase asks the module gate and every key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { correctStatusReport } from '@/app-layer/usecases/pm/status-report';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; reportId: string }>('pm_projects.edit', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await correctStatusReport(ctx, params.reportId), { status: 201 });
    }),
);
