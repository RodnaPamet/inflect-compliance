import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { recordCrmConsentWithdrawal } from '@/app-layer/usecases/crm/consent';
import { CrmConsentWithdrawalBody } from '@/app-layer/schemas/crm/seller.schemas';

/**
 * Record that a contact point withdrew consent for a purpose (`*`: every
 * purpose). Anyone who can see CRM may record a withdrawal: it only takes
 * away. A grant is never recorded here; it comes only from a form.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.view', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmConsentWithdrawalBody);
        return jsonResponse(await recordCrmConsentWithdrawal(ctx, body), { status: 201 });
    }),
);
