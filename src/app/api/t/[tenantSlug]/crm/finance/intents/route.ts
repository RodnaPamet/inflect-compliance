import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { listCrmInvoiceIntents, offerCrmInvoiceIntents } from '@/app-layer/usecases/crm/invoice-intents';
import { CrmInvoiceIntentListQuery, CrmInvoiceIntentOfferBody } from '@/app-layer/schemas/crm/invoice-intent.schemas';

/**
 * The finance queue (P06.3b): accepted quote revisions handed to finance,
 * newest first. Read by a person holding `crm.finance_review`, never a key.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.finance_review', async (req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listCrmInvoiceIntents(ctx, CrmInvoiceIntentListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

/**
 * Offer 1 to 20 accepted revisions to finance. 200 with one row per id, in
 * the order given: `CREATED`, `EXISTING` (the intent the revision already
 * has, whoever offered it) or `EXCLUDED` with a code. Nothing is invoiced or
 * sent.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.deals_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmInvoiceIntentOfferBody);
        return jsonResponse(await offerCrmInvoiceIntents(ctx, body));
    }),
);
