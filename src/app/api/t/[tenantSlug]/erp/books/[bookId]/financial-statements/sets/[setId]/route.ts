import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpStatements } from '@/app-layer/usecases/erp/statements/sets';

type Params = { tenantSlug: string; bookId: string; setId: string };

/** One set with its figures, checks and differences (P18.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId, setId } = await params;
        return jsonResponse(await getErpStatements(ctx, bookId, setId));
    }),
);
