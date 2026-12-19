/**
 * One of the organization's CRM rule templates (Inflect Business P11.3b):
 * every version, and each of the organization's workspaces' latest act on it.
 * A portfolio reader; a 404 unless the organization holds CRM.
 */
import { NextRequest } from 'next/server';
import { getOrgCtx } from '@/app-layer/context';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { getCrmRuleTemplate } from '@/app-layer/usecases/crm/rule-templates';

interface RouteContext {
    params: Promise<{ orgSlug: string; templateId: string }>;
}

export const GET = withApiErrorHandling(async (req: NextRequest, routeCtx: RouteContext) => {
    const params = await routeCtx.params;
    const ctx = await getOrgCtx(params, req);
    return jsonResponse(await getCrmRuleTemplate(ctx, params.templateId));
});
