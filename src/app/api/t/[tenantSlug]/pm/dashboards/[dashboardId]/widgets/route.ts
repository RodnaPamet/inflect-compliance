/**
 * A PM dashboard's widgets (Islestone module A23b; Islestone's route of the same
 * path, same licensor; its owner decisions 326 to 328): the whole list replaced
 * in one transaction on the version the caller read (`If-Match` required, 428
 * without; 409 `VERSION_CONFLICT` with the server's dashboard), at most 24
 * widgets, each configuration parsed. Its creator only, decided and audited by
 * the usecase.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { requirePermission } from '@/lib/security/permission-middleware';
import { setDashboardWidgets } from '@/app-layer/usecases/pm/dashboard';
import { SetDashboardWidgetsSchema } from '@/app-layer/schemas/pm/dashboard.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; dashboardId: string }>('pm_analytics.view', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SetDashboardWidgetsSchema);
        return jsonResponse(await setDashboardWidgets(ctx, params.dashboardId, input.widgets, expectedVersionFrom(req)));
    }),
);
