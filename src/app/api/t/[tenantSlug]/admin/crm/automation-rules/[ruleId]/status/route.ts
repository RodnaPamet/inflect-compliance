import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { setCrmAutomationRuleStatus } from '@/app-layer/usecases/crm/automation-rules';
import { CrmAutomationRuleStatusBody } from '@/app-layer/schemas/crm/automation.schemas';

/** Pause, resume or archive a CRM rule (P11.3a). Archived is final; the same status again changes nothing. */
export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; ruleId: string }>('crm.team_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmAutomationRuleStatusBody);
        return jsonResponse(await setCrmAutomationRuleStatus(ctx, params.ruleId, body.status));
    }),
);
