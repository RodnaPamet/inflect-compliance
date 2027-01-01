import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpAuthorityCheck } from '@/app-layer/usecases/erp/cutover/authority-check';

type Params = { tenantSlug: string; bookId: string };

/** Whether what a book does agrees with who writes each area (Inflect Business P27). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await getErpAuthorityCheck(ctx, bookId));
    }),
);
