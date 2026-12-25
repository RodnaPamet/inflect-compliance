import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { createErpBankAccount, listErpBankAccounts } from '@/app-layer/usecases/erp/bank-accounts';
import { ErpBankAccountBody, ErpBankAccountsQuery } from '@/app-layer/schemas/erp/bank.schemas';

type Params = { tenantSlug: string; bookId: string };

/** The bank accounts of a book (P20.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await listErpBankAccounts(ctx, bookId, ErpBankAccountsQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

/** Connect a bank account to the ledger account that keeps it (P20.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await createErpBankAccount(ctx, bookId, ErpBankAccountBody.parse(await req.json())));
    }),
);
