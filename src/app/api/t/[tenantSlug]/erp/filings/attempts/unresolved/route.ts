import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listUnresolvedErpFilingAttempts } from '@/app-layer/usecases/erp/filing/attempt-reads';
import { ErpFilingBookQuery } from '@/app-layer/schemas/erp/filing-packets.schemas';

type Params = { tenantSlug: string };

/** Attempts somebody still has to do something about, oldest first (P19). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        const input = ErpFilingBookQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listUnresolvedErpFilingAttempts(ctx, input));
    }),
);
