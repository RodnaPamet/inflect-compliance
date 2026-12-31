/**
 * The figures of the workspace's automation over the last 7, 30 or 90 days.
 *
 * (Islestone module A35d; Islestone's route of the same path, sub-phase 5.1b,
 * same licensor.)
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getAutomationAnalytics } from '@/app-layer/usecases/pm/automation-analytics';
import { AutomationAnalyticsQuerySchema } from '@/app-layer/schemas/pm/automation.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_automations.view', async (req: NextRequest, _args, ctx) => {
        const { days } = AutomationAnalyticsQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getAutomationAnalytics(ctx, Number(days)));
    }),
);
