import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { handOffErpFiling } from '@/app-layer/usecases/erp/filings';
import { ErpFilingHandOffBody } from '@/app-layer/schemas/erp/filings.schemas';

type Params = { tenantSlug: string; filingId: string };

/** Record that a filing was handed off through the portal under an authority (P14.2b). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.filings_manage', async (req: NextRequest, { params }, ctx) => {
        const { filingId } = await params;
        const body = ErpFilingHandOffBody.parse(await req.json());
        return jsonResponse(await handOffErpFiling(ctx, filingId, body));
    }),
);
