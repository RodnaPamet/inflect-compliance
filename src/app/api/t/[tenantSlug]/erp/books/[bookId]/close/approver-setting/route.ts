import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpCloseApproverSetting, setErpCloseApproverSetting } from '@/app-layer/usecases/erp/close/approver';
import { ErpCloseApproverSettingBody } from '@/app-layer/schemas/erp/close.schemas';

type Params = { tenantSlug: string; bookId: string };

/** Whether a book's assets, month closes and statements need a second person (P18). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await getErpCloseApproverSetting(ctx, { bookId }));
    }),
);

/** Turn it on or off. The usecase admits the workspace's owner only (P18). */
export const PUT = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const input = ErpCloseApproverSettingBody.parse(await req.json());
        return jsonResponse(await setErpCloseApproverSetting(ctx, { bookId, ...input }));
    }),
);
