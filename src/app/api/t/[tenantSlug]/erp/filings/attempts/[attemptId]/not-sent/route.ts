import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { recordErpFilingNotSent } from '@/app-layer/usecases/erp/filing/attempt-outcomes';
import { ErpFilingAttemptNotSentBody } from '@/app-layer/schemas/erp/filing-packets.schemas';

type Params = { tenantSlug: string; attemptId: string };

/** The portal shows that nothing arrived, so the filing can be tried again (P19). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.filings_manage', async (req: NextRequest, { params }, ctx) => {
        const { attemptId } = await params;
        const input = ErpFilingAttemptNotSentBody.parse(await req.json());
        return jsonResponse(await recordErpFilingNotSent(ctx, attemptId, input));
    }),
);
