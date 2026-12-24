import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { renderErpSalesDocument } from '@/app-layer/usecases/erp/sales-documents';

type Params = { tenantSlug: string; documentId: string };

/** The rendered document (revision 1), from its frozen content; rendering writes nothing (P16.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { documentId } = await params;
        return jsonResponse(await renderErpSalesDocument(ctx, documentId));
    }),
);
