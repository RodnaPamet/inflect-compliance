import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpPayableReturns } from '@/app-layer/usecases/erp/nap-payment-offers';

type Params = { tenantSlug: string; bookId: string };

/** What approved tax returns leave to pay that nobody has asked for yet (P31). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await listErpPayableReturns(ctx, bookId));
    }),
);
