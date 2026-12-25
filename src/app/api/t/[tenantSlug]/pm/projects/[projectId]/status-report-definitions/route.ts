/**
 * What a project reports on (Islestone module 7.4b): its status report
 * definitions, archived ones included, with the dates each proposes for its next
 * report (GET), and setting one up (POST: `name`, `frequency`, `sections`,
 * `ownerUserId` or null). 409 `STATUS_REPORT_NAME_TAKEN` and `STATUS_REPORT_LIMIT`.
 *
 * Keys: read under `pm_analytics.view`, as the project's Status page is, changed
 * under `pm_projects.edit`. The usecase asks the module gate and every key again,
 * and refuses anybody but a signed-in person.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { createStatusReportDefinition, listStatusReportDefinitions } from '@/app-layer/usecases/pm/status-report-definition';
import { StatusReportDefinitionInputSchema } from '@/app-layer/schemas/pm/status-report.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_analytics.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await listStatusReportDefinitions(ctx, params.projectId));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await createStatusReportDefinition(ctx, params.projectId, await parseJsonBody(req, StatusReportDefinitionInputSchema)), { status: 201 });
    }),
);
