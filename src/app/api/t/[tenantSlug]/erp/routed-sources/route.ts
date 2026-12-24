import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { bindErpSource, listErpRoutedSources } from '@/app-layer/usecases/erp/routing';
import { ErpRoutedSourceListQuery, ErpSourceBindBody } from '@/app-layer/schemas/erp/routing.schemas';

type Params = { tenantSlug: string };

/** Routed sources (P14.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _c, ctx) => {
        const query = ErpRoutedSourceListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse({ items: await listErpRoutedSources(ctx, query) });
    }),
);

/** Bind one approved source revision to the route in force on its day; a replay returns the first binding. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, _c, ctx) => {
        const body = ErpSourceBindBody.parse(await req.json());
        const bound = await bindErpSource(ctx, body);
        return jsonResponse(bound, { status: bound.replayed ? 200 : 201 });
    }),
);
