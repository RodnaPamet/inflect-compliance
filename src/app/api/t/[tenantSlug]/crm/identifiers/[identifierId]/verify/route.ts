import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { verifyCrmIdentifier } from '@/app-layer/usecases/crm/accounts';

/**
 * Mark an identifier verified, after checking it at its register. A number
 * another account already carries verified is refused: that customer exists.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, identifierId: string }>('crm.accounts_manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await verifyCrmIdentifier(ctx, params.identifierId));
    }),
);
