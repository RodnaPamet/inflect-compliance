import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { postErpSalesDocument } from '@/app-layer/usecases/erp/document-posting';
import { ErpSalesPostingBody } from '@/app-layer/schemas/erp/posting.schemas';

type Params = { tenantSlug: string; documentId: string };

/** Post an issued document's billing (and any recognition) to the ledger (P16.3a). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { documentId } = await params;
        const body = ErpSalesPostingBody.parse(await req.json());
        return jsonResponse(await postErpSalesDocument(ctx, documentId, body));
    }),
);
