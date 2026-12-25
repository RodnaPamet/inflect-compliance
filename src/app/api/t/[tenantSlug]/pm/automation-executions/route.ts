/**
 * The executions of automation rules, the newest first: the workspace's, one
 * rule's (`ruleId`) or one cascade's (`rootExecutionId`), keyset-paged.
 *
 * (Islestone module A35d; Islestone's route of the same path, sub-phase 5.1a,
 * same licensor.)
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listAutomationExecutions } from '@/app-layer/usecases/pm/automation-execution';
import { AutomationExecutionListQuerySchema } from '@/app-layer/schemas/pm/automation.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_automations.view', async (req: NextRequest, _args, ctx) => {
        return jsonResponse(await listAutomationExecutions(ctx, AutomationExecutionListQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams))));
    }),
);
