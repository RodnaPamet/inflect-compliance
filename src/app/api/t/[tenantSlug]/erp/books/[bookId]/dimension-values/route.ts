import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { createErpDimensionValue, listErpDimensionValues } from '@/app-layer/usecases/erp/ledger-accounts';
import { ErpDimensionValueCreateBody, ErpDimensionValueListQuery } from '@/app-layer/schemas/erp/ledger.schemas';

type Params = { tenantSlug: string; bookId: string };

/** A book's dimension values (P15.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpDimensionValueListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpDimensionValues(ctx, bookId, query));
    }),
);

/** Add a dimension value; the same value again replays it. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const body = ErpDimensionValueCreateBody.parse(await req.json());
        const value = await createErpDimensionValue(ctx, bookId, body);
        return jsonResponse(value, { status: value.replayed ? 200 : 201 });
    }),
);
