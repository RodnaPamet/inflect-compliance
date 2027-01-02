import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { decideErpYearInventory } from '@/app-layer/usecases/erp/year-end/inventories';
import { ErpInventoryDecisionBody } from '@/app-layer/schemas/erp/year-end.schemas';

type Params = { tenantSlug: string; bookId: string; inventoryId: string };

/** Confirm a record of the count, or decline it (P35). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { bookId, inventoryId } = await params;
        return jsonResponse(await decideErpYearInventory(ctx, bookId, inventoryId, ErpInventoryDecisionBody.parse(await req.json())));
    }),
);
