import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { updateErpAssetClass } from '@/app-layer/usecases/erp/assets/classes';
import { ErpAssetClassChangeBody } from '@/app-layer/schemas/erp/assets.schemas';

type Params = { tenantSlug: string; bookId: string; classId: string };

/** Change or retire an asset class, naming the version read. Assets keep what they were approved with (P18.1). */
export const PATCH = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId, classId } = await params;
        const body = ErpAssetClassChangeBody.parse(await req.json());
        return jsonResponse(await updateErpAssetClass(ctx, bookId, classId, body));
    }),
);
