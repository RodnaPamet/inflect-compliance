import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { recordErpFilingUncertain } from '@/app-layer/usecases/erp/filing/attempt-outcomes';
import { ErpFilingAttemptUncertainBody } from '@/app-layer/schemas/erp/filing-packets.schemas';

type Params = { tenantSlug: string; attemptId: string };

/** Nobody can say whether the file arrived. The attempt is never repeated (P19). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.filings_manage', async (req: NextRequest, { params }, ctx) => {
        const { attemptId } = await params;
        const input = ErpFilingAttemptUncertainBody.parse(await req.json());
        return jsonResponse(await recordErpFilingUncertain(ctx, attemptId, input));
    }),
);
