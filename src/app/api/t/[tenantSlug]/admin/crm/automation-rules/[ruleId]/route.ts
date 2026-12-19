import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { getCrmAutomationRule, reviseCrmAutomationRule } from '@/app-layer/usecases/crm/automation-rules';
import { CrmAutomationRuleReviseBody } from '@/app-layer/schemas/crm/automation.schemas';

/** One CRM rule with its revisions, latest runs and firings, and whether its author still stands (P11.3a). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; ruleId: string }>('crm.team_manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmAutomationRule(ctx, params.ruleId));
    }),
);

/**
 * Change a rule's configuration or label, naming the revision read (409
 * `CRM_STALE_VERSION` otherwise). A changed configuration is a new revision;
 * an event emitted under an earlier one creates nothing.
 */
export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; ruleId: string }>('crm.team_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmAutomationRuleReviseBody);
        return jsonResponse(await reviseCrmAutomationRule(ctx, params.ruleId, body));
    }),
);
