import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { recordErpTaxProcessingDecision } from '@/app-layer/usecases/erp/tax-filings';
import { ErpTaxProcessingBody } from '@/app-layer/schemas/erp/tax.schemas';

type Params = { tenantSlug: string; packageId: string };

/** Record НАП's processing decision (P17.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.filings_manage', async (req: NextRequest, { params }, ctx) => {
        const { packageId } = await params;
        const input = ErpTaxProcessingBody.parse(await req.json());
        return jsonResponse(await recordErpTaxProcessingDecision(ctx, packageId, input));
    }),
);
