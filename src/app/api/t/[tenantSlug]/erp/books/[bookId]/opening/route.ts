import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { importErpOpening } from '@/app-layer/usecases/erp/journals';
import { ErpOpeningImportBody } from '@/app-layer/schemas/erp/ledger.schemas';

type Params = { tenantSlug: string; bookId: string };

/**
 * Import a book's opening balances as a restricted OPENING draft (P15.1b).
 * The same opening again changes nothing; a second person posts it.
 */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const body = ErpOpeningImportBody.parse(await req.json());
        const journal = await importErpOpening(ctx, bookId, body);
        return jsonResponse(journal, { status: journal.replayed ? 200 : 201 });
    }),
);
