/**
 * File a status report draft (Islestone module 7.4b): from then on nobody changes
 * it, the database included. `If-Match` required (428 without; 409
 * `VERSION_CONFLICT`), so what is filed is what the person read; 409
 * `REPORT_FIGURES_OLD` when its figures were read on an earlier day.
 *
 * Key: `pm_projects.edit`; the usecase asks the module gate and every key again,
 * and refuses anybody but a signed-in person.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { requirePermission } from '@/lib/security/permission-middleware';
import { fileStatusReport } from '@/app-layer/usecases/pm/status-report';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; reportId: string }>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await fileStatusReport(ctx, params.reportId, expectedVersionFrom(req)));
    }),
);
