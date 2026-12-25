import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { importErpCloseBalances, listErpCloseImports } from '@/app-layer/usecases/erp/close/imports';
import { ErpCloseImportBody, ErpCloseImportListQuery } from '@/app-layer/schemas/erp/close.schemas';

type Params = { tenantSlug: string; bookId: string };

/** The balances brought from systems outside the books (P18.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpCloseImportListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpCloseImports(ctx, bookId, query));
    }),
);

/** Bring a month's closing balances from a system outside the books (P18.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const input = ErpCloseImportBody.parse(await req.json());
        const result = await importErpCloseBalances(ctx, { ...input, bookId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
