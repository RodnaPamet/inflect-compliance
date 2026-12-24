import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpCutoverVersionBody } from '@/app-layer/schemas/erp/cutover.schemas';
import { voidErpNumberTakenAfterRestore } from '@/app-layer/usecases/erp/cutover/recover-document';

type Params = { tenantSlug: string; effectId: string };

/** Void the document that took a lost document's number after the restore (Inflect Business P27). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { effectId } = await params;
        const input = ErpCutoverVersionBody.parse(await req.json());
        return jsonResponse(await voidErpNumberTakenAfterRestore(ctx, effectId, input));
    }),
);
