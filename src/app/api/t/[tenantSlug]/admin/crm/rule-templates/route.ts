import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listCrmRuleTemplatesForWorkspace } from '@/app-layer/usecases/crm/rule-template-apply';

/**
 * The organization's CRM rule templates as this workspace sees them, each with
 * this workspace's latest act on it (P11.3b). A retired template is listed
 * only while this workspace's rule is still linked to it. A person only.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.team_manage', async (_req, _routeArgs, ctx) => {
        return jsonResponse(await listCrmRuleTemplatesForWorkspace(ctx));
    }),
);
