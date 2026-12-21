import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpBook } from '@/app-layer/usecases/erp/books';

type Params = { tenantSlug: string; bookId: string };

/** One ERP book with its periods, policy revisions and the policy in force (P14.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await getErpBook(ctx, bookId));
    }),
);
