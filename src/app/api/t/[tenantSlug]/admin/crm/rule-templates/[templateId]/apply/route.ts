import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { applyCrmRuleTemplate, previewCrmRuleTemplateApply } from '@/app-layer/usecases/crm/rule-template-apply';
import { CrmRuleTemplateApplyBody, CrmRuleTemplateApplyPreviewQuery } from '@/app-layer/schemas/crm/rule-template.schemas';

/**
 * What applying a version (`version=`, the newest when absent) would do to
 * this workspace's rule: make a paused rule, or update the linked one where
 * this workspace never changed a field, and which fields it keeps (P11.3b).
 * Reads only.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; templateId: string }>('crm.team_manage', async (req: NextRequest, { params }, ctx) => {
        const query = CrmRuleTemplateApplyPreviewQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await previewCrmRuleTemplateApply(ctx, params.templateId, query.version));
    }),
);

/**
 * Apply a version here, naming the latest act read and a command id (201, or
 * 200 for a replay or for the version applied last, which writes nothing).
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; templateId: string }>('crm.team_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmRuleTemplateApplyBody);
        const result = await applyCrmRuleTemplate(ctx, params.templateId, body);
        return jsonResponse(result, { status: result.application && !result.replayed ? 201 : 200 });
    }),
);
