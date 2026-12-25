/**
 * Change what a project reports on (Islestone module 7.4b): the whole definition,
 * on the version the form was opened with (`If-Match` required, 428 without; 409
 * `VERSION_CONFLICT`). It reaches the next draft; reports already made keep theirs.
 *
 * Key: `pm_projects.edit`; the usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { requirePermission } from '@/lib/security/permission-middleware';
import { updateStatusReportDefinition } from '@/app-layer/usecases/pm/status-report-definition';
import { StatusReportDefinitionInputSchema } from '@/app-layer/schemas/pm/status-report.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string; definitionId: string }>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, StatusReportDefinitionInputSchema);
        return jsonResponse(await updateStatusReportDefinition(ctx, params.projectId, params.definitionId, input, expectedVersionFrom(req)));
    }),
);
