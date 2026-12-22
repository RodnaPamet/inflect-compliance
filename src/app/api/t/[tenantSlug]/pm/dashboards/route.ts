/**
 * PM dashboards (Islestone module A23b; Islestone's route of the same path, same
 * licensor; its owner decisions 326 and 329): the caller's own and every shared
 * one, with the default described (GET); save one (POST). `pm_analytics.view`;
 * a shared one also needs `pm_analytics.share`, asked and audited by the
 * usecase.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { createDashboard, listDashboards } from '@/app-layer/usecases/pm/dashboard';
import { CreateDashboardSchema } from '@/app-layer/schemas/pm/dashboard.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_analytics.view', async (_req: NextRequest, _args, ctx) => {
        return jsonResponse(await listDashboards(ctx));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_analytics.view', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, CreateDashboardSchema);
        return jsonResponse(await createDashboard(ctx, input), { status: 201 });
    }),
);
