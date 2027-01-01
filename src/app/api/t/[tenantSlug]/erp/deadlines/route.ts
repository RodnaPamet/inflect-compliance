import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpDeadlines } from '@/app-layer/usecases/erp/duties';
import { ErpDeadlinesQuery } from '@/app-layer/schemas/erp/checks.schemas';

type Params = { tenantSlug: string };

/** Every duty of a book due in a year, when, by which text, and how it stands (P30). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        return jsonResponse(await getErpDeadlines(ctx, ErpDeadlinesQuery.parse(Object.fromEntries(req.nextUrl.searchParams))));
    }),
);
