import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpStatementComparatives, proposeErpStatementComparative } from '@/app-layer/usecases/erp/statements/comparatives';
import { ErpStatementComparativeBody, ErpStatementYearQuery } from '@/app-layer/schemas/erp/statements.schemas';

type Params = { tenantSlug: string; bookId: string };

/** Prior years as they were filed outside ERP (P18.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpStatementYearQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpStatementComparatives(ctx, bookId, query));
    }),
);

/** Enter a prior year's figures from the filed statements (P18.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const input = ErpStatementComparativeBody.parse(await req.json());
        const result = await proposeErpStatementComparative(ctx, bookId, input);
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
