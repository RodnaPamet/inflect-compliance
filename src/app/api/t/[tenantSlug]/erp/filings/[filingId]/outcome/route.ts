import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { recordErpFilingOutcome } from '@/app-layer/usecases/erp/filings';
import { ErpFilingOutcomeBody } from '@/app-layer/schemas/erp/filings.schemas';

type Params = { tenantSlug: string; filingId: string };

/** Record a filing's outcome: filed with its reference, or not required (P14.2b). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.filings_manage', async (req: NextRequest, { params }, ctx) => {
        const { filingId } = await params;
        const body = ErpFilingOutcomeBody.parse(await req.json());
        return jsonResponse(await recordErpFilingOutcome(ctx, filingId, body));
    }),
);
