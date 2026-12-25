/**
 * Read a status report draft's figures again, as the project stands now
 * (Islestone module 7.4b); what people wrote stays. `If-Match` required (428
 * without; 409 `VERSION_CONFLICT`); 409 `REPORT_FILED`; 422 `ANALYTICS_TOO_LARGE`.
 *
 * Key: `pm_projects.edit`; the usecase asks the module gate and every key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { requirePermission } from '@/lib/security/permission-middleware';
import { refreshStatusReportFigures } from '@/app-layer/usecases/pm/status-report';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; reportId: string }>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await refreshStatusReportFigures(ctx, params.reportId, expectedVersionFrom(req)));
    }),
);
