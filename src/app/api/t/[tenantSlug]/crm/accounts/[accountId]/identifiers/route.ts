import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { addCrmIdentifier } from '@/app-layer/usecases/crm/accounts';
import { CrmIdentifierBody } from '@/app-layer/schemas/crm/seller.schemas';

/**
 * Add an unverified company or VAT number to an account. Only a verified
 * one is an identity.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, accountId: string }>('crm.accounts_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmIdentifierBody);
        return jsonResponse(await addCrmIdentifier(ctx, params.accountId, body), { status: 201 });
    }),
);
