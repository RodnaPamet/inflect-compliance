/**
 * Archive or restore what a project reports on (`{ archived }`; Islestone module
 * 7.4b). Nobody starts a draft of an archived one; its reports stay readable.
 *
 * Key: `pm_projects.edit`; the usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { setStatusReportDefinitionArchived } from '@/app-layer/usecases/pm/status-report-definition';
import { ArchiveStatusReportDefinitionSchema } from '@/app-layer/schemas/pm/status-report.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string; definitionId: string }>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await setStatusReportDefinitionArchived(ctx, params.projectId, params.definitionId, (await parseJsonBody(req, ArchiveStatusReportDefinitionSchema)).archived));
    }),
);
