import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { decideErpTaxEntry } from '@/app-layer/usecases/erp/tax-entries';
import { ErpTaxEntryDecisionBody } from '@/app-layer/schemas/erp/tax.schemas';

type Params = { tenantSlug: string; entryId: string };

/** Decide a held entry: an exclusion, or the period of a correction (P17.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { entryId } = await params;
        const input = ErpTaxEntryDecisionBody.parse(await req.json());
        return jsonResponse(await decideErpTaxEntry(ctx, entryId, input));
    }),
);
