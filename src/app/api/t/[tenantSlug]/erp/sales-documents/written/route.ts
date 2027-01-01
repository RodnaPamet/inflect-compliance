import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { writeErpSalesInvoice } from '@/app-layer/usecases/erp/sales-documents';
import { ErpWrittenInvoiceBody } from '@/app-layer/schemas/erp/sales.schemas';

type Params = { tenantSlug: string };

/** Write and issue an invoice in one step; a retry answers with the same document. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, _route, ctx) => {
        const doc = await writeErpSalesInvoice(ctx, ErpWrittenInvoiceBody.parse(await req.json()));
        return jsonResponse(doc, { status: doc.replayed ? 200 : 201 });
    }),
);
