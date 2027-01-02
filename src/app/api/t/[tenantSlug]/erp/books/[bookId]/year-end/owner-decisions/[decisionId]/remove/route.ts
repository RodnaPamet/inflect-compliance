import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { removeErpOwnerDecision } from '@/app-layer/usecases/erp/year-end/owner-decisions';
import { ErpYearEndVersionBody } from '@/app-layer/schemas/erp/year-end.schemas';

type Params = { tenantSlug: string; bookId: string; decisionId: string };

/** Remove a decision entered in error (P35). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId, decisionId } = await params;
        return jsonResponse(await removeErpOwnerDecision(ctx, bookId, decisionId, ErpYearEndVersionBody.parse(await req.json())));
    }),
);
