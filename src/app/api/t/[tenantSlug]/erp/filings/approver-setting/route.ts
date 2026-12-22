import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpFilingApproverSetting, setErpFilingApproverSetting } from '@/app-layer/usecases/erp/filing/approver';
import { ErpFilingApproverSettingBody, ErpFilingBookQuery } from '@/app-layer/schemas/erp/filing-packets.schemas';

type Params = { tenantSlug: string };

/** Whether a book's corporate tax and SAF-T filings need a second person (P19). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        const input = ErpFilingBookQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getErpFilingApproverSetting(ctx, input));
    }),
);

/** Turn it on or off. The usecase admits the workspace's owner only (P19). */
export const PUT = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, _route, ctx) => {
        const input = ErpFilingApproverSettingBody.parse(await req.json());
        return jsonResponse(await setErpFilingApproverSetting(ctx, input));
    }),
);
