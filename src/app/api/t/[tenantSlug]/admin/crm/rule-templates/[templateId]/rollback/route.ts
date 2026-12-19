import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { previewCrmRuleTemplateRollback, rollbackCrmRuleTemplate } from '@/app-layer/usecases/crm/rule-template-apply';
import { CrmRuleTemplateRollbackBody } from '@/app-layer/schemas/crm/rule-template.schemas';

/**
 * What rolling back this workspace's latest act on the template would do:
 * return the rule to the act before it where this workspace never changed a
 * field, or archive the rule or end only the link (P11.3b). Reads only.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; templateId: string }>('crm.team_manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await previewCrmRuleTemplateRollback(ctx, params.templateId));
    }),
);

/** Roll back the latest act here, naming it and a command id (201, or 200 for a replay). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; templateId: string }>('crm.team_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmRuleTemplateRollbackBody);
        const result = await rollbackCrmRuleTemplate(ctx, params.templateId, body);
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
