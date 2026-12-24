import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { updateErpBankProfile } from '@/app-layer/usecases/erp/bank-accounts';
import { ErpBankProfileChangeBody } from '@/app-layer/schemas/erp/bank.schemas';

type Params = { tenantSlug: string; profileId: string };

/** Change or archive a mapping profile (P20.1). */
export const PATCH = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (req: NextRequest, { params }, ctx) => {
        const { profileId } = await params;
        return jsonResponse(await updateErpBankProfile(ctx, profileId, ErpBankProfileChangeBody.parse(await req.json())));
    }),
);
