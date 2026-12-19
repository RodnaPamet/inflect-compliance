/**
 * The organization's CRM rule templates (Inflect Business P11.3b).
 *
 *   GET  → the templates (retired ones with `includeRetired=true`) and whether
 *          the caller may change them (a portfolio reader)
 *   POST → write a template and its first version (canManageModules, 201)
 *
 * Every act is a 404 unless the organization holds CRM. A refused POST writes
 * an `ORG_AUTHZ_DENIED` row (`requireOrgPermission`); a change writes
 * `ORG_CRM_RULE_TEMPLATE_CHANGED` in the usecase.
 */
import { NextRequest } from 'next/server';
import { getOrgCtx } from '@/app-layer/context';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requireOrgPermission } from '@/lib/security/org-permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { createCrmRuleTemplate, listCrmRuleTemplates } from '@/app-layer/usecases/crm/rule-templates';
import { CrmRuleTemplateCreateBody, CrmRuleTemplateListQuery } from '@/app-layer/schemas/crm/rule-template.schemas';

interface RouteContext {
    params: Promise<{ orgSlug: string }>;
}

export const GET = withApiErrorHandling(async (req: NextRequest, routeCtx: RouteContext) => {
    const ctx = await getOrgCtx(await routeCtx.params, req);
    const query = CrmRuleTemplateListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
    return jsonResponse(await listCrmRuleTemplates(ctx, { includeRetired: query.includeRetired ?? false }));
});

export const POST = withApiErrorHandling(
    requireOrgPermission<{ orgSlug: string }>('canManageModules', async (req, _args, ctx) => {
        const body = await parseJsonBody(req, CrmRuleTemplateCreateBody);
        const made = await createCrmRuleTemplate(ctx, body);
        return jsonResponse(made, { status: made.replayed ? 200 : 201 });
    }),
);
