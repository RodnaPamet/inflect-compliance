/**
 * One PM dashboard (Islestone module A23b; Islestone's route of the same path,
 * same licensor; its owner decisions 326 and 329): read it (GET; another
 * person's personal one is a 404), rename or share it (PATCH; its creator,
 * `If-Match` checked when sent), delete it (DELETE; its creator, or a module
 * Admin for a shared one, audited `DASHBOARD_MODERATED`). The route's key is
 * `pm_analytics.view`; the usecase decides the rest and audits a refusal.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { requirePermission } from '@/lib/security/permission-middleware';
import { deleteDashboard, getDashboard, updateDashboard } from '@/app-layer/usecases/pm/dashboard';
import { UpdateDashboardSchema } from '@/app-layer/schemas/pm/dashboard.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; dashboardId: string }>('pm_analytics.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getDashboard(ctx, params.dashboardId));
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; dashboardId: string }>('pm_analytics.view', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, UpdateDashboardSchema);
        return jsonResponse(await updateDashboard(ctx, params.dashboardId, input, expectedVersionFrom(req)));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; dashboardId: string }>('pm_analytics.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await deleteDashboard(ctx, params.dashboardId));
    }),
);
