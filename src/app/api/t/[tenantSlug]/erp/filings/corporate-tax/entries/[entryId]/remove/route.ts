import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { removeErpCitEntry } from '@/app-layer/usecases/erp/cit/entries';
import { ErpCitEntryRemoveBody } from '@/app-layer/schemas/erp/cit.schemas';

type Params = { tenantSlug: string; entryId: string };

/** Take a stated amount out of the year (P19). It stays on record. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { entryId } = await params;
        const input = ErpCitEntryRemoveBody.parse(await req.json());
        return jsonResponse(await removeErpCitEntry(ctx, entryId, input));
    }),
);
