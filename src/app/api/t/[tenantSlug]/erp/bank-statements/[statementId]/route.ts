import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpBankStatement } from '@/app-layer/usecases/erp/bank-statements';
import { ErpBankStatementQuery } from '@/app-layer/schemas/erp/bank.schemas';

type Params = { tenantSlug: string; statementId: string };

/** One bank statement with its lines (P20.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (req: NextRequest, { params }, ctx) => {
        const { statementId } = await params;
        return jsonResponse(await getErpBankStatement(ctx, statementId, ErpBankStatementQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);
