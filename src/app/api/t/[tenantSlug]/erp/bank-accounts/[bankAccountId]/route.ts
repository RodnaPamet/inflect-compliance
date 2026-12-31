import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { updateErpBankAccount } from '@/app-layer/usecases/erp/bank-accounts';
import { ErpBankAccountChangeBody } from '@/app-layer/schemas/erp/bank.schemas';

type Params = { tenantSlug: string; bankAccountId: string };

/** Rename a bank account, or close it for good (P20.1). */
export const PATCH = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (req: NextRequest, { params }, ctx) => {
        const { bankAccountId } = await params;
        return jsonResponse(await updateErpBankAccount(ctx, bankAccountId, ErpBankAccountChangeBody.parse(await req.json())));
    }),
);
