import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpTaxApproverSetting, setErpTaxApproverSetting } from '@/app-layer/usecases/erp/tax-approver';
import { ErpTaxApproverSettingBody, ErpTaxBookQuery } from '@/app-layer/schemas/erp/tax.schemas';

/** Whether a book's VAT returns need a second person (P17). */
export const GET = withApiErrorHandling(
    requirePermission('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        const input = ErpTaxBookQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getErpTaxApproverSetting(ctx, input));
    }),
);

/** Turn it on or off. The usecase admits the workspace's owner only (P17). */
export const PUT = withApiErrorHandling(
    requirePermission('erp_accounting.accounting_approve', async (req: NextRequest, _route, ctx) => {
        const input = ErpTaxApproverSettingBody.parse(await req.json());
        return jsonResponse(await setErpTaxApproverSetting(ctx, input));
    }),
);
