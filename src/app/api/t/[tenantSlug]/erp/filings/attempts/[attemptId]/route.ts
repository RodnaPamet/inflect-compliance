import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpFilingAttempt } from '@/app-layer/usecases/erp/filing/attempt-reads';

type Params = { tenantSlug: string; attemptId: string };

/** One attempt with its history and what this person may record (P19). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { attemptId } = await params;
        return jsonResponse(await getErpFilingAttempt(ctx, attemptId));
    }),
);
