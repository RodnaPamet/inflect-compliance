import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { recordNapAuthorityCheck } from '@/app-layer/usecases/erp/filings';
import { ErpNapAuthorityCheckBody } from '@/app-layer/schemas/erp/filings.schemas';

type Params = { tenantSlug: string; authorityId: string };

/** Record the outcome of checking an authority in the portal (P14.2b). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.filings_manage', async (req: NextRequest, { params }, ctx) => {
        const { authorityId } = await params;
        const body = ErpNapAuthorityCheckBody.parse(await req.json());
        return jsonResponse(await recordNapAuthorityCheck(ctx, authorityId, body));
    }),
);
