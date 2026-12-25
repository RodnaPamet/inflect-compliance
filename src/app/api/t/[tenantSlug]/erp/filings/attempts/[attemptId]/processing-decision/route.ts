import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { recordErpFilingDecision } from '@/app-layer/usecases/erp/filing/attempt-outcomes';
import { ErpFilingAttemptDecisionBody } from '@/app-layer/schemas/erp/filing-packets.schemas';

type Params = { tenantSlug: string; attemptId: string };

/** Record whether the authority accepted or refused the filing (P19). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.filings_manage', async (req: NextRequest, { params }, ctx) => {
        const { attemptId } = await params;
        const input = ErpFilingAttemptDecisionBody.parse(await req.json());
        return jsonResponse(await recordErpFilingDecision(ctx, attemptId, input));
    }),
);
