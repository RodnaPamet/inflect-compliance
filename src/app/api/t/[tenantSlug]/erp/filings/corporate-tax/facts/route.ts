import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { setErpCitFacts } from '@/app-layer/usecases/erp/cit/facts';
import { ErpCitFactsBody } from '@/app-layer/schemas/erp/cit.schemas';

type Params = { tenantSlug: string };

/** State what the books cannot know about a tax year (P19). The whole statement is replaced. */
export const PUT = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, _route, ctx) => {
        const input = ErpCitFactsBody.parse(await req.json());
        return jsonResponse(await setErpCitFacts(ctx, input));
    }),
);
