import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { traceErpJournalLine } from '@/app-layer/usecases/erp/ledger-reports';

type Params = { tenantSlug: string; lineId: string };

/** A journal line traced to its journal, source event and open item (P15.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { lineId } = await params;
        return jsonResponse(await traceErpJournalLine(ctx, lineId));
    }),
);
