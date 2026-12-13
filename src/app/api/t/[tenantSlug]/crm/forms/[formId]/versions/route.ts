import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { publishCrmIntakeForm } from '@/app-layer/usecases/crm/intake-forms';
import { CrmIntakeFormPublishBody } from '@/app-layer/schemas/crm/seller.schemas';

/**
 * Publish a new version of a form, naming the form version it read. A
 * version is written once and never changed.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, formId: string }>('crm.forms_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmIntakeFormPublishBody);
        return jsonResponse(await publishCrmIntakeForm(ctx, params.formId, body), { status: 201 });
    }),
);
