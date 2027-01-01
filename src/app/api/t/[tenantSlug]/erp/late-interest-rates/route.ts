import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpLateInterestRates, recordErpLateInterestRate } from '@/app-layer/usecases/erp/late-interest-rates';
import { ErpLateInterestRateBody } from '@/app-layer/schemas/erp/open-items.schemas';

type Params = { tenantSlug: string };

/** The rates late interest between businesses is worked out at, by half-year (P31). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, _route, ctx) => jsonResponse(await listErpLateInterestRates(ctx))),
);

/** Record the rate of a later half-year, as a person read it on the bank's page. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, _route, ctx) => {
        return jsonResponse(await recordErpLateInterestRate(ctx, ErpLateInterestRateBody.parse(await req.json())));
    }),
);
