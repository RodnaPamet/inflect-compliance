/**
 * Retire a CRM rule template, or restore it (Inflect Business P11.3b). A
 * retired template is applied nowhere new; every workspace that applied it
 * keeps its rule and can still roll it back. canManageModules; a 404 unless
 * the organization holds CRM.
 */
import { withApiErrorHandling } from '@/lib/errors/api';
import { requireOrgPermission } from '@/lib/security/org-permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { setCrmRuleTemplateStatus } from '@/app-layer/usecases/crm/rule-templates';
import { CrmRuleTemplateStatusBody } from '@/app-layer/schemas/crm/rule-template.schemas';

export const PUT = withApiErrorHandling(
    requireOrgPermission<{ orgSlug: string; templateId: string }>('canManageModules', async (req, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmRuleTemplateStatusBody);
        return jsonResponse(await setCrmRuleTemplateStatus(ctx, params.templateId, body.status));
    }),
);
