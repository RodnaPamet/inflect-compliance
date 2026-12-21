import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { createErpBook, listErpBooks } from '@/app-layer/usecases/erp/books';
import { ErpBookCreateBody } from '@/app-layer/schemas/erp/books.schemas';

/** ERP books (P14.2): list, and open one with its first period. */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_accounting.view', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse({ items: await listErpBooks(ctx) });
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_accounting.accounting_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = ErpBookCreateBody.parse(await req.json());
        return jsonResponse(await createErpBook(ctx, body), { status: 201 });
    }),
);
