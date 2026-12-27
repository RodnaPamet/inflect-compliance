/**
 * A project's status reports (Islestone module 7.4b), drafts among them, the last
 * drafted first, 25 to a page (GET, `?cursor=`), and starting one on a period
 * (POST: `definitionId`, `from`, `to`). One report per definition and period: 409
 * `REPORT_DRAFT_OPEN` or `REPORT_PERIOD_FILED`, naming it (`reportId`). A new
 * draft reads the project's figures, with the Status page's bounds: 400
 * `ANALYTICS_RANGE` past 366 days, 422 `ANALYTICS_TOO_LARGE`.
 *
 * Keys: read under `pm_analytics.view`, written under `pm_projects.edit`. The
 * usecase asks the module gate and every key again, and refuses anybody but a
 * signed-in person.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { draftStatusReport, listStatusReports } from '@/app-layer/usecases/pm/status-report';
import { DraftStatusReportSchema, ListStatusReportsQuerySchema } from '@/app-layer/schemas/pm/status-report.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_analytics.view', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await listStatusReports(ctx, params.projectId, ListStatusReportsQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams))));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await draftStatusReport(ctx, params.projectId, await parseJsonBody(req, DraftStatusReportSchema)), { status: 201 });
    }),
);
