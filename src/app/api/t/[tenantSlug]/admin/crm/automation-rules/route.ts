import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { createCrmAutomationRule, listCrmAutomationRules } from '@/app-layer/usecases/crm/automation-rules';
import { CrmAutomationRuleCreateBody, CrmAutomationRuleListQuery } from '@/app-layer/schemas/crm/automation.schemas';

/** Every CRM rule, archived ones only when `includeArchived=true` (P11.3a). A person only. */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.team_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const query = CrmAutomationRuleListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listCrmAutomationRules(ctx, { includeArchived: query.includeArchived ?? false }));
    }),
);

/**
 * Make an idle-deal rule (201): after how many idle days a deal gets one
 * follow-up task, the cooldown, the daily limit, the pipeline and the task.
 * It is paused unless `enabled` is true, and it acts as its author.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.team_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmAutomationRuleCreateBody);
        return jsonResponse(await createCrmAutomationRule(ctx, body), { status: 201 });
    }),
);
