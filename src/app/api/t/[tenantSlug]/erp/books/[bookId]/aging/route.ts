import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpAging } from '@/app-layer/usecases/erp/open-items';
import { ErpAgingQuery } from '@/app-layer/schemas/erp/open-items.schemas';

type Params = { tenantSlug: string; bookId: string };

/** Aging of a book's receivables or payables as of a day, disputed amounts apart (P16.3b). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const input = ErpAgingQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getErpAging(ctx, bookId, input));
    }),
);
