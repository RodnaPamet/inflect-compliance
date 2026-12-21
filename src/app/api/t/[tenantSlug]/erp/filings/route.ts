import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { createErpFiling, listErpFilings } from '@/app-layer/usecases/erp/filings';
import { ErpFilingCreateBody, ErpFilingListQuery } from '@/app-layer/schemas/erp/filings.schemas';

type Params = { tenantSlug: string };

/** The НАП filing register (P14.2b). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _c, ctx) => {
        const query = ErpFilingListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse({ items: await listErpFilings(ctx, query) });
    }),
);

/** Add an obligation; the same book, service and period replays. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.filings_manage', async (req: NextRequest, _c, ctx) => {
        const body = ErpFilingCreateBody.parse(await req.json());
        const filing = await createErpFiling(ctx, body);
        return jsonResponse(filing, { status: filing.replayed ? 200 : 201 });
    }),
);
