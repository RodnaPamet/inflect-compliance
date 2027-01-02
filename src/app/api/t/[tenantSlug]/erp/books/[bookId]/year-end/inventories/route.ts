import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { stateErpYearInventory } from '@/app-layer/usecases/erp/year-end/inventories';
import { ErpYearInventoryBody } from '@/app-layer/schemas/erp/year-end.schemas';

type Params = { tenantSlug: string; bookId: string };

/** Record the yearly count, or that a small company owes none (P35). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const result = await stateErpYearInventory(ctx, bookId, ErpYearInventoryBody.parse(await req.json()));
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
