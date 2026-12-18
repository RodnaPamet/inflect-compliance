import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { liftCrmSuppression } from '@/app-layer/usecases/crm/marketing-suppressions';
import { CrmSuppressionLiftBody } from '@/app-layer/schemas/crm/marketing.schemas';

/**
 * Lift the stop the caller read (P09.1): a sales manager's own act, never a
 * key's or an import's. A stop recorded or lifted meanwhile is 409
 * `CRM_SUPPRESSION_LIFT_STALE`.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, suppressionId: string }>('crm.team_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmSuppressionLiftBody);
        return jsonResponse(await liftCrmSuppression(ctx, params.suppressionId, body), { status: 201 });
    }),
);
