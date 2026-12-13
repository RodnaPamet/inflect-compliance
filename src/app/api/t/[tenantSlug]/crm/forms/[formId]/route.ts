import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getCrmIntakeForm } from '@/app-layer/usecases/crm/intake-forms';

/**
 * A form and the version it takes submissions on.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, formId: string }>('crm.forms_manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmIntakeForm(ctx, params.formId));
    }),
);
