import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { submitErpStatements } from '@/app-layer/usecases/erp/statements/sets';
import { ErpStatementVersionBody } from '@/app-layer/schemas/erp/statements.schemas';

type Params = { tenantSlug: string; bookId: string; setId: string };

/** Submit a draft without open differences for approval (P18.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId, setId } = await params;
        const input = ErpStatementVersionBody.parse(await req.json());
        return jsonResponse(await submitErpStatements(ctx, bookId, setId, input));
    }),
);
