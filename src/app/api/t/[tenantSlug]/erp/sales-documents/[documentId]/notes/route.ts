import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { issueErpSalesNote } from '@/app-layer/usecases/erp/sales-documents';
import { ErpSalesNoteBody } from '@/app-layer/schemas/erp/sales.schemas';

type Params = { tenantSlug: string; documentId: string };

/** Issue a debit or credit note relating to an issued invoice (P16.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { documentId } = await params;
        const body = ErpSalesNoteBody.parse(await req.json());
        const doc = await issueErpSalesNote(ctx, documentId, body);
        return jsonResponse(doc, { status: doc.replayed ? 200 : 201 });
    }),
);
