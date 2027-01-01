import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpRateProposal, readErpReferenceRates } from '@/app-layer/usecases/erp/reference-rates';
import { ErpRateProposalQuery, ErpRateReadBody } from '@/app-layer/schemas/erp/checks.schemas';

type Params = { tenantSlug: string };

/** The European Central Bank's rate proposed for a day (P30). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        return jsonResponse(await getErpRateProposal(ctx, ErpRateProposalQuery.parse(Object.fromEntries(req.nextUrl.searchParams))));
    }),
);

/** Read the bank's published rates now. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, _route, ctx) => {
        ErpRateReadBody.parse(await req.json());
        return jsonResponse(await readErpReferenceRates(ctx));
    }),
);
