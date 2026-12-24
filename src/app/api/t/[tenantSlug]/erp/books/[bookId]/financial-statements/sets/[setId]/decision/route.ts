import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { approveErpStatements, returnErpStatements } from '@/app-layer/usecases/erp/statements/sets';
import { ErpStatementSetDecisionBody } from '@/app-layer/schemas/erp/statements.schemas';

type Params = { tenantSlug: string; bookId: string; setId: string };

/** Another person approves the statements or sends them back with a code (P18.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { bookId, setId } = await params;
        const input = ErpStatementSetDecisionBody.parse(await req.json());
        return jsonResponse(input.decision === 'APPROVE' ? await approveErpStatements(ctx, bookId, setId, input) : await returnErpStatements(ctx, bookId, setId, input));
    }),
);
