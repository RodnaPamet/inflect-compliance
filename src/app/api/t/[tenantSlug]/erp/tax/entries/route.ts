import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { decideErpTaxSource, listErpTaxEntries } from '@/app-layer/usecases/erp/tax-entries';
import { ErpTaxEntryBody, ErpTaxEntryListQuery } from '@/app-layer/schemas/erp/tax.schemas';

/** The tax decisions of a book (P17.1). */
export const GET = withApiErrorHandling(
    requirePermission('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        const input = ErpTaxEntryListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpTaxEntries(ctx, input));
    }),
);

/** Classify a document, leave it out with a reason, or block an unsupported case (P17.1). */
export const POST = withApiErrorHandling(
    requirePermission('erp_accounting.accounting_manage', async (req: NextRequest, _route, ctx) => {
        const input = ErpTaxEntryBody.parse(await req.json());
        const result = await decideErpTaxSource(ctx, input);
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
