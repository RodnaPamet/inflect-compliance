import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { updateErpDimensionValue } from '@/app-layer/usecases/erp/ledger-accounts';
import { ErpDimensionValueChangeBody } from '@/app-layer/schemas/erp/ledger.schemas';

type Params = { tenantSlug: string; valueId: string };

/** Rename a dimension value or switch it off for new lines (P15.1). */
export const PATCH = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { valueId } = await params;
        const body = ErpDimensionValueChangeBody.parse(await req.json());
        return jsonResponse(await updateErpDimensionValue(ctx, valueId, body));
    }),
);
