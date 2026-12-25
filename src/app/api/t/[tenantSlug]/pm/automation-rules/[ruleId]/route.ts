/**
 * One automation rule: read, change and archive (`If-Match` names the version).
 *
 * (Islestone module A35d; Islestone's route of the same path, sub-phase 5.1a,
 * same licensor.) A change is a signed-in person's, under `pm_automations.manage`.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { requirePermission } from '@/lib/security/permission-middleware';
import { archiveAutomationRule, getAutomationRule, updateAutomationRule } from '@/app-layer/usecases/pm/automation-rule';
import { UpdateAutomationRuleSchema } from '@/app-layer/schemas/pm/automation.schemas';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; ruleId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('pm_automations.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getAutomationRule(ctx, params.ruleId));
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<Params>('pm_automations.manage', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, UpdateAutomationRuleSchema);
        return jsonResponse(await updateAutomationRule(ctx, params.ruleId, input, expectedVersionFrom(req)));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<Params>('pm_automations.manage', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await archiveAutomationRule(ctx, params.ruleId, expectedVersionFrom(req)));
    }),
);
