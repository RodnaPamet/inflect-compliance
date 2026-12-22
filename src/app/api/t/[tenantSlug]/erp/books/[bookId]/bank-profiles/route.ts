import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { createErpBankProfile, listErpBankProfiles } from '@/app-layer/usecases/erp/bank-accounts';
import { ErpBankProfileBody } from '@/app-layer/schemas/erp/bank.schemas';

type Params = { tenantSlug: string; bookId: string };

/** How each bank writes its statement files (P20.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await listErpBankProfiles(ctx, bookId));
    }),
);

/** Save how one bank writes its statement files (P20.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await createErpBankProfile(ctx, bookId, ErpBankProfileBody.parse(await req.json())));
    }),
);
