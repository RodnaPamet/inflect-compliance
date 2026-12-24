import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { draftErpJournal, listErpJournals } from '@/app-layer/usecases/erp/journals';
import { ErpJournalDraftBody, ErpJournalListQuery } from '@/app-layer/schemas/erp/ledger.schemas';

type Params = { tenantSlug: string; bookId: string };

/** A book's journals, newest first (P15.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpJournalListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpJournals(ctx, bookId, query));
    }),
);

/** Draft a manual journal; the same command id and content replays it. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const body = ErpJournalDraftBody.parse(await req.json());
        const journal = await draftErpJournal(ctx, bookId, body);
        return jsonResponse(journal, { status: journal.replayed ? 200 : 201 });
    }),
);
