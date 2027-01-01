import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpCollectionItem } from '@/app-layer/usecases/erp/collection';
import { ErpCollectionItemQuery } from '@/app-layer/schemas/erp/open-items.schemas';

type Params = { tenantSlug: string; openItemId: string };

/** One receivable: its late interest half-year by half-year, and every reminder about it (P31). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { openItemId } = await params;
        const input = ErpCollectionItemQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getErpCollectionItem(ctx, openItemId, input));
    }),
);
