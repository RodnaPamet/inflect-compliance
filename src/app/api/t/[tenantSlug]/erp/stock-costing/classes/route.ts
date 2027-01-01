import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { createErpCostClass } from '@/app-layer/usecases/erp/costing/setup';
import { ErpCostClassBody } from '@/app-layer/schemas/erp/costing.schemas';

type Params = { tenantSlug: string };

/** Add a class of items that is costed its own way (P26.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, _context, ctx) => {
        const body = ErpCostClassBody.parse(await req.json());
        return jsonResponse(await createErpCostClass(ctx, body), { status: 201 });
    }),
);
