import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { separateErpBankLine } from '@/app-layer/usecases/erp/bank-statements';

type Params = { tenantSlug: string; lineId: string };

/** Count a line a person took for another transaction on its own (P20.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (_req: NextRequest, { params }, ctx) => {
        const { lineId } = await params;
        return jsonResponse(await separateErpBankLine(ctx, lineId));
    }),
);
