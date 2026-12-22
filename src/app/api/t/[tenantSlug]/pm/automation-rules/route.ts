/**
 * The workspace's automation rules: list, and make one.
 *
 * (Islestone module A35d; Islestone's route of the same path, sub-phase 5.1a,
 * same licensor.) Read under `pm_automations.view`, made under
 * `pm_automations.manage` by a signed-in person.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { createAutomationRule, listAutomationRules } from '@/app-layer/usecases/pm/automation-rule';
import { AutomationRuleListQuerySchema, CreateAutomationRuleSchema } from '@/app-layer/schemas/pm/automation.schemas';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('pm_automations.view', async (req: NextRequest, _args, ctx) => {
        return jsonResponse(await listAutomationRules(ctx, AutomationRuleListQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams))));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<Params>('pm_automations.manage', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, CreateAutomationRuleSchema);
        return jsonResponse(await createAutomationRule(ctx, input), { status: 201 });
    }),
);
