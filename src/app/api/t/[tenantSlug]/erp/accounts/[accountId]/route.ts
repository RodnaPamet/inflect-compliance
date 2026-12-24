import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpAccount, updateErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { ErpAccountChangeBody } from '@/app-layer/schemas/erp/ledger.schemas';

type Params = { tenantSlug: string; accountId: string };

/** One account of a chart (P15.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { accountId } = await params;
        return jsonResponse(await getErpAccount(ctx, accountId));
    }),
);

/** Change an account's label, mapping, restriction, dimensions or last day. */
export const PATCH = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { accountId } = await params;
        const body = ErpAccountChangeBody.parse(await req.json());
        return jsonResponse(await updateErpAccount(ctx, accountId, body));
    }),
);
