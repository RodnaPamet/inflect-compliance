import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpBankReconciliation } from '@/app-layer/usecases/erp/bank-reconciliation';
import { ErpBankReconciliationQuery } from '@/app-layer/schemas/erp/bank.schemas';

type Params = { tenantSlug: string; bankAccountId: string };

/** One bank account tied to its ledger account, with every outstanding item (P20.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (req: NextRequest, { params }, ctx) => {
        const { bankAccountId } = await params;
        return jsonResponse(await getErpBankReconciliation(ctx, bankAccountId, ErpBankReconciliationQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);
