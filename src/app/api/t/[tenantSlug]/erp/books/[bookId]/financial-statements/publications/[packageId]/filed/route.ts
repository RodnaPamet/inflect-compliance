import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { recordErpPublicationFiled } from '@/app-layer/usecases/erp/statements/publication';
import { ErpPublicationFiledBody } from '@/app-layer/schemas/erp/statements.schemas';

type Params = { tenantSlug: string; bookId: string; packageId: string };

/** Record the number the agency gave when a person filed the package (P18.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.filings_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId, packageId } = await params;
        const input = ErpPublicationFiledBody.parse(await req.json());
        return jsonResponse(await recordErpPublicationFiled(ctx, bookId, packageId, input));
    }),
);
