import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { addErpCitEntry } from '@/app-layer/usecases/erp/cit/entries';
import { ErpCitEntryBody } from '@/app-layer/schemas/erp/cit.schemas';

type Params = { tenantSlug: string };

/** State a row, an earlier loss or a paid advance with its proof (P19); the same command replays. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, _route, ctx) => {
        const input = ErpCitEntryBody.parse(await req.json());
        const entry = await addErpCitEntry(ctx, input);
        return jsonResponse(entry, { status: entry.replayed ? 200 : 201 });
    }),
);
