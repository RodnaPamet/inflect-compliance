import { NextRequest } from 'next/server';
import { listLedgerBalances, recordLedgerBalance } from '@/app-layer/usecases/audit-inventory-ledger';
import { InventoryAuditQuerySchema, RecordLedgerBalanceSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/** The balances of the inventory accounts recorded for an audit (Infleqt Audit 7a). */
export const GET = withApiErrorHandling(
    requirePermission('audits.view', async (req: NextRequest, _routeArgs, ctx) => {
        const query = InventoryAuditQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listLedgerBalances(ctx, query));
    }),
);

/** Record the balance one or more stock lists should agree with. A correction is another record. */
export const POST = withApiErrorHandling(
    requirePermission('audits.fieldwork', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, RecordLedgerBalanceSchema);
        return jsonResponse(await recordLedgerBalance(ctx, body), { status: 201 });
    }),
);
