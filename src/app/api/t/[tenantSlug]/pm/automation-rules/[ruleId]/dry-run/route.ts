/**
 * "Test": what a rule would do with a work item or an earlier event. Writes nothing.
 *
 * (Islestone module A35d; Islestone's route of the same path, sub-phase 5.1b,
 * same licensor.)
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { dryRunAutomationRule } from '@/app-layer/usecases/pm/automation-execution';
import { DryRunAutomationRuleSchema } from '@/app-layer/schemas/pm/automation.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; ruleId: string }>('pm_automations.view', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, DryRunAutomationRuleSchema);
        return jsonResponse(await dryRunAutomationRule(ctx, params.ruleId, input));
    }),
);
