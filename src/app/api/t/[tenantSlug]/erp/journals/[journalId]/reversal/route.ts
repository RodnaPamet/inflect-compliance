import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { reverseErpJournal } from '@/app-layer/usecases/erp/journals';
import { ErpJournalReversalBody } from '@/app-layer/schemas/erp/ledger.schemas';

type Params = { tenantSlug: string; journalId: string };

/** Draft the reversal of a posted journal; a second person posts it. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { journalId } = await params;
        const body = ErpJournalReversalBody.parse(await req.json());
        const reversal = await reverseErpJournal(ctx, journalId, body);
        return jsonResponse(reversal, { status: reversal.replayed ? 200 : 201 });
    }),
);
