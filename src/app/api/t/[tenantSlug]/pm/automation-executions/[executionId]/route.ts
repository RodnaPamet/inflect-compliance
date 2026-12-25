/**
 * One execution: read it, or cancel it while it has not ended.
 *
 * (Islestone module A35d; Islestone's route of the same path, sub-phase 5.1a,
 * same licensor.) A cancel is a signed-in person's, under `pm_automations.manage`.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { cancelAutomationExecution, getAutomationExecution } from '@/app-layer/usecases/pm/automation-execution';
import { CancelAutomationExecutionSchema } from '@/app-layer/schemas/pm/automation.schemas';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; executionId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('pm_automations.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getAutomationExecution(ctx, params.executionId));
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<Params>('pm_automations.manage', async (req: NextRequest, { params }, ctx) => {
        await parseJsonBody(req, CancelAutomationExecutionSchema);
        return jsonResponse(await cancelAutomationExecution(ctx, params.executionId));
    }),
);
