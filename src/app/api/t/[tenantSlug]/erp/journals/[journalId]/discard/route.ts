import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { discardErpJournal } from '@/app-layer/usecases/erp/journals';
import { ErpJournalVersionBody } from '@/app-layer/schemas/erp/ledger.schemas';

type Params = { tenantSlug: string; journalId: string };

/** Discard a draft. A posted journal is reversed, never discarded. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { journalId } = await params;
        const body = ErpJournalVersionBody.parse(await req.json());
        return jsonResponse(await discardErpJournal(ctx, journalId, body));
    }),
);
