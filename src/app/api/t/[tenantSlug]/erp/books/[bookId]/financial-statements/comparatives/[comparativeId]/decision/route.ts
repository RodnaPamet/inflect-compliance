import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { decideErpStatementComparative } from '@/app-layer/usecases/erp/statements/comparatives';
import { ErpStatementYearDecisionBody } from '@/app-layer/schemas/erp/statements.schemas';

type Params = { tenantSlug: string; bookId: string; comparativeId: string };

/** Another person approves or rejects entered prior year figures (P18.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { bookId, comparativeId } = await params;
        const input = ErpStatementYearDecisionBody.parse(await req.json());
        return jsonResponse(await decideErpStatementComparative(ctx, bookId, comparativeId, input));
    }),
);
