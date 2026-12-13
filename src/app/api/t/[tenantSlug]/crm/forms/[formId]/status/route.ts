import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { setCrmIntakeFormStatus } from '@/app-layer/usecases/crm/intake-forms';
import { CrmIntakeFormStatusBody } from '@/app-layer/schemas/crm/seller.schemas';

/**
 * Pause, resume or archive a form. A paused or archived form takes no
 * submission.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, formId: string }>('crm.forms_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmIntakeFormStatusBody);
        return jsonResponse(await setCrmIntakeFormStatus(ctx, params.formId, body));
    }),
);
