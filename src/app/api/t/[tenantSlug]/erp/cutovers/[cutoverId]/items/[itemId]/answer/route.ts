import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpCutoverAnswerBody } from '@/app-layer/schemas/erp/cutover.schemas';
import { answerErpCutoverItem } from '@/app-layer/usecases/erp/cutover/checklist';

type Params = { tenantSlug: string; cutoverId: string; itemId: string };

/** Answer one line of the checklist (Inflect Business P27). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { cutoverId, itemId } = await params;
        const input = ErpCutoverAnswerBody.parse(await req.json());
        return jsonResponse(await answerErpCutoverItem(ctx, cutoverId, itemId, input));
    }),
);
