import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpLostDocumentRecoverBody } from '@/app-layer/schemas/erp/cutover.schemas';
import { readErpLostDocument } from '@/app-layer/usecases/erp/cutover/lost-document';
import { recoverErpSalesDocument } from '@/app-layer/usecases/erp/cutover/recover-document';

type Params = { tenantSlug: string; effectId: string };

/** What is known of a lost sales document, and recording it again under its own number (Inflect Business P27). The usecase also asks for the key that issues. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { effectId } = await params;
        return jsonResponse(await readErpLostDocument(ctx, effectId));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { effectId } = await params;
        const input = ErpLostDocumentRecoverBody.parse(await req.json());
        return jsonResponse(await recoverErpSalesDocument(ctx, effectId, input));
    }),
);
