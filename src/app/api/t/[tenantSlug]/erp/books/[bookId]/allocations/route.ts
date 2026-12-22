import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { allocateErpOpenItems } from '@/app-layer/usecases/erp/open-items';
import { ErpAllocationBody } from '@/app-layer/schemas/erp/open-items.schemas';

type Params = { tenantSlug: string; bookId: string };

/** Match an amount between a debit and a credit open item (P16.3b). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const input = ErpAllocationBody.parse(await req.json());
        return jsonResponse(await allocateErpOpenItems(ctx, bookId, input));
    }),
);
