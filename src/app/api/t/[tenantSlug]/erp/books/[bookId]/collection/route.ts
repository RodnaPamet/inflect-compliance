import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpCollection } from '@/app-layer/usecases/erp/collection';
import { ErpCollectionQuery } from '@/app-layer/schemas/erp/open-items.schemas';

type Params = { tenantSlug: string; bookId: string };

/** Who owes the book's company what, by age, and the overdue receivables one by one (P31). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const input = ErpCollectionQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getErpCollection(ctx, bookId, input));
    }),
);
