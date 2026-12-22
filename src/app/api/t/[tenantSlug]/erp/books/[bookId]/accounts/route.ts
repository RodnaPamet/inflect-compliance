import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { createErpAccount, listErpAccounts } from '@/app-layer/usecases/erp/ledger-accounts';
import { ErpAccountCreateBody, ErpAccountListQuery } from '@/app-layer/schemas/erp/ledger.schemas';

type Params = { tenantSlug: string; bookId: string };

/** A book's chart of accounts, by code (P15.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpAccountListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpAccounts(ctx, bookId, query));
    }),
);

/** Add an account; the same definition under its code replays it. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const body = ErpAccountCreateBody.parse(await req.json());
        const account = await createErpAccount(ctx, bookId, body);
        return jsonResponse(account, { status: account.replayed ? 200 : 201 });
    }),
);
