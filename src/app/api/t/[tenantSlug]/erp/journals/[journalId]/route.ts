import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpJournal } from '@/app-layer/usecases/erp/journals';

type Params = { tenantSlug: string; journalId: string };

/** One journal, its lines, its source and its reversal (P15.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { journalId } = await params;
        return jsonResponse(await getErpJournal(ctx, journalId));
    }),
);
