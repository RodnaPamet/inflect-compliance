import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { activateNapAuthority } from '@/app-layer/usecases/erp/filings';
import { ErpNapAuthorityActivateBody } from '@/app-layer/schemas/erp/filings.schemas';

type Params = { tenantSlug: string; authorityId: string };

/** Activate a requested authority with its one-time code, by another person (P14.2b). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.filings_manage', async (req: NextRequest, { params }, ctx) => {
        const { authorityId } = await params;
        const body = ErpNapAuthorityActivateBody.parse(await req.json());
        return jsonResponse(await activateNapAuthority(ctx, authorityId, body));
    }),
);
