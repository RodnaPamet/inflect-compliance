import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { revokeCrmQuoteDocumentLink } from '@/app-layer/usecases/crm/quote-documents';

/**
 * Revoke a customer link (P06.3a), by its creator or a `crm.team_manage`
 * holder. Revoking a revoked link answers it as it stands. The link opens
 * nothing afterwards.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, linkId: string }>('crm.deals_manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse({ link: await revokeCrmQuoteDocumentLink(ctx, params.linkId) });
    }),
);
