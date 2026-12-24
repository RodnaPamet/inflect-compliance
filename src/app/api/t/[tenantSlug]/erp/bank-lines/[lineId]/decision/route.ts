import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { decideErpBankLine } from '@/app-layer/usecases/erp/bank-statements';
import { ErpBankLineDecisionBody } from '@/app-layer/schemas/erp/bank.schemas';

type Params = { tenantSlug: string; lineId: string };

/** Say which transaction a line in review is (P20.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (req: NextRequest, { params }, ctx) => {
        const { lineId } = await params;
        return jsonResponse(await decideErpBankLine(ctx, lineId, ErpBankLineDecisionBody.parse(await req.json())));
    }),
);
