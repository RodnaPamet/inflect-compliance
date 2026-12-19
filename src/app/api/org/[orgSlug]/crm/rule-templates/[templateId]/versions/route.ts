/**
 * Write a CRM rule template's next version (Inflect Business P11.3b), naming
 * the version read (409 `CRM_STALE_VERSION` otherwise). Values equal to the
 * newest version's write nothing. No workspace's rule moves: each applies the
 * version itself. canManageModules; a 404 unless the organization holds CRM.
 */
import { withApiErrorHandling } from '@/lib/errors/api';
import { requireOrgPermission } from '@/lib/security/org-permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { versionCrmRuleTemplate } from '@/app-layer/usecases/crm/rule-templates';
import { CrmRuleTemplateVersionBody } from '@/app-layer/schemas/crm/rule-template.schemas';

export const POST = withApiErrorHandling(
    requireOrgPermission<{ orgSlug: string; templateId: string }>('canManageModules', async (req, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmRuleTemplateVersionBody);
        const result = await versionCrmRuleTemplate(ctx, params.templateId, body);
        return jsonResponse(result, { status: result.changed && !result.replayed ? 201 : 200 });
    }),
);
