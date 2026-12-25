import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { handOffErpFilingAttempt } from '@/app-layer/usecases/erp/filing/attempts';
import { ErpFilingAttemptHandoffBody } from '@/app-layer/schemas/erp/filing-packets.schemas';

type Params = { tenantSlug: string; attemptId: string };

/** Hand the files to a person to sign and upload in the portal (P19). Inflect sends nothing. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.filings_manage', async (req: NextRequest, { params }, ctx) => {
        const { attemptId } = await params;
        const input = ErpFilingAttemptHandoffBody.parse(await req.json());
        return jsonResponse(await handOffErpFilingAttempt(ctx, attemptId, input));
    }),
);
