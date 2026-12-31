/**
 * "Run again" on an earlier execution's event, and "Run now" on a work item:
 * one new execution of this rule, naming the person. Answered before it runs.
 *
 * (Islestone module A35d; Islestone's route of the same path, sub-phases 5.1a
 * and 5.1b, same licensor.)
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { runAutomationRuleByHand } from '@/app-layer/usecases/pm/automation-execution';
import { RetriggerAutomationRuleSchema } from '@/app-layer/schemas/pm/automation.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; ruleId: string }>('pm_automations.manage', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, RetriggerAutomationRuleSchema);
        return jsonResponse(await runAutomationRuleByHand(ctx, params.ruleId, input), { status: 202 });
    }),
);
