import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpStatements, prepareErpStatements } from '@/app-layer/usecases/erp/statements/sets';
import { ErpStatementSetBody, ErpStatementSetListQuery } from '@/app-layer/schemas/erp/statements.schemas';

type Params = { tenantSlug: string; bookId: string };

/** A book's statement sets, without their figures (P18.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpStatementSetListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpStatements(ctx, bookId, query));
    }),
);

/** Prepare a year's statements from the ledger as a draft (P18.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const input = ErpStatementSetBody.parse(await req.json());
        const result = await prepareErpStatements(ctx, bookId, input);
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
