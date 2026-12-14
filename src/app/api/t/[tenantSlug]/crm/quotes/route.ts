import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { createCrmQuote, listCrmQuotes } from '@/app-layer/usecases/crm/quotes';
import { CrmQuoteCreateBody, CrmQuoteListQuery } from '@/app-layer/schemas/crm/quote.schemas';

/**
 * The quotes the caller may see (a quote is seen where its deal is), and a
 * new quote on a deal the caller may work, priced by the server as its first
 * revision (P06.1). A repeated `Idempotency-Key` (or `createKey`) with the
 * same input returns the recorded quote (200); another input under it is
 * refused (409).
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.view', async (req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listCrmQuotes(ctx, CrmQuoteListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.deals_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmQuoteCreateBody);
        const createKey = body.createKey ?? req.headers.get('idempotency-key') ?? undefined;
        const result = await createCrmQuote(ctx, { ...body, createKey });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
