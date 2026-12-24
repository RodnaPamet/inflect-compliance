import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { changeErpFilingAttemptOwner } from '@/app-layer/usecases/erp/filing/attempts';
import { ErpFilingAttemptOwnerBody } from '@/app-layer/schemas/erp/filing-packets.schemas';

type Params = { tenantSlug: string; attemptId: string };

/** Give an attempt to somebody else to answer for (P19). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.filings_manage', async (req: NextRequest, { params }, ctx) => {
        const { attemptId } = await params;
        const input = ErpFilingAttemptOwnerBody.parse(await req.json());
        return jsonResponse(await changeErpFilingAttemptOwner(ctx, attemptId, input));
    }),
);
