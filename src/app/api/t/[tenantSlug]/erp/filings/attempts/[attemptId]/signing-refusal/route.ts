import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { recordErpFilingSigningRefusal } from '@/app-layer/usecases/erp/filing/attempt-outcomes';
import { ErpFilingAttemptSigningBody } from '@/app-layer/schemas/erp/filing-packets.schemas';

type Params = { tenantSlug: string; attemptId: string };

/** The file could not be signed, so nothing was sent (P19). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.filings_manage', async (req: NextRequest, { params }, ctx) => {
        const { attemptId } = await params;
        const input = ErpFilingAttemptSigningBody.parse(await req.json());
        return jsonResponse(await recordErpFilingSigningRefusal(ctx, attemptId, input));
    }),
);
