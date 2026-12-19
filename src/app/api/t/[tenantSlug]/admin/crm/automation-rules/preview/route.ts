import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { previewCrmAutomationRule } from '@/app-layer/usecases/crm/automation-rules';
import { CrmAutomationRulePreviewBody } from '@/app-layer/schemas/crm/automation.schemas';

/**
 * What a rule would do now, written nowhere (P11.3a): each idle deal the
 * rule would follow up, or why not (already followed up, cooling down, over
 * the daily limit). A POST because it takes a configuration; it changes nothing.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.team_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmAutomationRulePreviewBody);
        return jsonResponse(await previewCrmAutomationRule(ctx, body));
    }),
);
