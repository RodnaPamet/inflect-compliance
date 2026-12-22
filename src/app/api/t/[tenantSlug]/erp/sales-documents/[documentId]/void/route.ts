import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { voidErpSalesDocument } from '@/app-layer/usecases/erp/sales-documents';
import { ErpSalesVoidBody } from '@/app-layer/schemas/erp/sales.schemas';

type Params = { tenantSlug: string; documentId: string };

/** Void an unposted document of an open period; it keeps its number (P16.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { documentId } = await params;
        const body = ErpSalesVoidBody.parse(await req.json());
        return jsonResponse(await voidErpSalesDocument(ctx, documentId, body));
    }),
);
