import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpStockExports, prepareErpStockExport } from '@/app-layer/usecases/erp/costing/exports';
import { ErpStockExportBody, ErpStockExportListQuery } from '@/app-layer/schemas/erp/costing.schemas';

type Params = { tenantSlug: string; bookId: string };

/** The stock exports made for an audit, the newest first (P26.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpStockExportListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpStockExports(ctx, bookId, query));
    }),
);

/** Open a stock export for an audit, or a revision of one (P26.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const body = ErpStockExportBody.parse(await req.json());
        const r = await prepareErpStockExport(ctx, bookId, body);
        return jsonResponse(r, { status: r.replayed ? 200 : 201 });
    }),
);
