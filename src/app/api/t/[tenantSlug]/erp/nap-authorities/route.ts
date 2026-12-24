import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listNapAuthorities, requestNapAuthority } from '@/app-layer/usecases/erp/filings';
import { ErpNapAuthorityRequestBody } from '@/app-layer/schemas/erp/filings.schemas';

type Params = { tenantSlug: string };

/** НАП authorities, with their state read today (P14.2b). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, _c, ctx) => {
        return jsonResponse({ items: await listNapAuthorities(ctx) });
    }),
);

/** Request an authority; the one-time activation code is in this answer only. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.filings_manage', async (req: NextRequest, _c, ctx) => {
        const body = ErpNapAuthorityRequestBody.parse(await req.json());
        return jsonResponse(await requestNapAuthority(ctx, body), { status: 201 });
    }),
);
