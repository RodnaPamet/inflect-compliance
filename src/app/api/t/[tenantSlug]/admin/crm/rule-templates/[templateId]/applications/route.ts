import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listCrmRuleTemplateApplications } from '@/app-layer/usecases/crm/rule-template-apply';

/** This workspace's applications and rollbacks of one template, newest first (P11.3b). A person only. */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; templateId: string }>('crm.team_manage', async (_req, { params }, ctx) => {
        return jsonResponse(await listCrmRuleTemplateApplications(ctx, params.templateId));
    }),
);
