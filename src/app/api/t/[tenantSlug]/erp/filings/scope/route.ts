import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpFilingScopes, proposeErpFilingScope } from '@/app-layer/usecases/erp/filing/scope';
import { ErpFilingScopeListQuery, ErpFilingScopeProposeBody } from '@/app-layer/schemas/erp/filing-packets.schemas';

type Params = { tenantSlug: string };

/** What was stated and decided about owing these filings, newest first (P19). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        const input = ErpFilingScopeListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpFilingScopes(ctx, input));
    }),
);

/** State whether a filing is owed, on facts and a document, for another person to approve. The same command replays. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.filings_manage', async (req: NextRequest, _route, ctx) => {
        const input = ErpFilingScopeProposeBody.parse(await req.json());
        const result = await proposeErpFilingScope(ctx, input);
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
