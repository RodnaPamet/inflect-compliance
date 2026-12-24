import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpStatementMappings, setErpStatementMapping } from '@/app-layer/usecases/erp/statements/mappings';
import { ErpStatementMappingBody } from '@/app-layer/schemas/erp/statements.schemas';

type Params = { tenantSlug: string; bookId: string };

/** Every posting account with the line, cash-flow line and equity column it goes to (P18.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await listErpStatementMappings(ctx, bookId));
    }),
);

/** Map an account to another cash-flow line or equity column: a new revision (P18.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const input = ErpStatementMappingBody.parse(await req.json());
        const result = await setErpStatementMapping(ctx, bookId, input);
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
