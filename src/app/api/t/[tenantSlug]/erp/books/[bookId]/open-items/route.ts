import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpOpenItems } from '@/app-layer/usecases/erp/open-items';
import { ErpOpenItemsQuery } from '@/app-layer/schemas/erp/open-items.schemas';

type Params = { tenantSlug: string; bookId: string };

/** A book's open items on one side, with what is allocated and disputed as of a day (P16.3b). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const input = ErpOpenItemsQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpOpenItems(ctx, bookId, input));
    }),
);
