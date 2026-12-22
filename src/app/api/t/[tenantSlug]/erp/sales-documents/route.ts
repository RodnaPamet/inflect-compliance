import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { issueErpSalesInvoice, listErpSalesDocuments } from '@/app-layer/usecases/erp/sales-documents';
import { ErpSalesDocumentListQuery, ErpSalesInvoiceBody } from '@/app-layer/schemas/erp/sales.schemas';

type Params = { tenantSlug: string };

/** A workspace's sales documents, newest first (P16.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        const query = ErpSalesDocumentListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpSalesDocuments(ctx, query));
    }),
);

/** Issue the invoice of a source revision routed to ERP; a retry answers with the same document. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, _route, ctx) => {
        const body = ErpSalesInvoiceBody.parse(await req.json());
        const doc = await issueErpSalesInvoice(ctx, body);
        return jsonResponse(doc, { status: doc.replayed ? 200 : 201 });
    }),
);
