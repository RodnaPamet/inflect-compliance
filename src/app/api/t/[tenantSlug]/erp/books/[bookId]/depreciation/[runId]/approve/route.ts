import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { approveErpDepreciation } from '@/app-layer/usecases/erp/assets/depreciation';
import { ErpAssetStepBody } from '@/app-layer/schemas/erp/assets.schemas';

type Params = { tenantSlug: string; bookId: string; runId: string };

/** Approve a batch another person prepared, and post its journal (P18.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { bookId, runId } = await params;
        const body = ErpAssetStepBody.parse(await req.json());
        return jsonResponse(await approveErpDepreciation(ctx, bookId, runId, body));
    }),
);
